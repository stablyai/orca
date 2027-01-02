import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { mobileChatShownName } from '../session/fork/mobile-fork-marked-name'
import { CancelledError, useQueryClient } from '@tanstack/react-query'
import { mobileStructuredSessionStatusFeed } from '../session/native-chat/agent-session/mobile-structured-session-status-feed'
import type { AgentSessionConversationNames } from '#shared/agent-session/conversation-naming/agent-session-conversation-names'
import { subscribeSharedClientEvents } from '../transport/connection/shared-client-events'
import { useForceReconnect } from '../transport/connection/host-client-hooks'
import { useWorkspaceClient } from '../worktree/execution-hosts/use-workspace-client'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { connectionRetryAction } from '../transport/connection/connection-retry-action'
import type {
  AiVaultScanIssue,
  AiVaultScope,
  AiVaultSession
} from '#shared/ai-vault/contracts/ai-vault-types'
import { createAiVaultSessionWorktreeResolver } from '#shared/ai-vault/session-display/ai-vault-session-worktree'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import { defineHostQuery, readHostQueryLive, useHostQuery } from '../query/host-query'
import { hostScreenState } from '../query/host-query-screen-state'
import {
  deriveMobileAiVaultScopePaths,
  mobileAiVaultScanScopeArgs,
  type MobileAiVaultProjectSetup
} from './agent-history-scope-paths'
import {
  agentHistoryCapabilityRead,
  agentHistorySessionScan
} from './mobile-agent-history-operations'
import { interpretOrThrowRefusalMessage } from '../transport/rpc/rpc-refusal-message'
import { MOBILE_AI_VAULT_CAPABILITY } from './agent-history-capability'
import { agentHistoryStorage } from './agent-history-storage'
import { translate } from '../i18n/mobile-i18n'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

export { MOBILE_AI_VAULT_CAPABILITY }

// Match desktop SESSION_LIMIT=500 for recency only; host separately caps in-scope union, so large responses still need virtualization/lazy previews.
const MOBILE_AI_VAULT_SESSION_LIMIT = 500
const EMPTY_NAMES: AgentSessionConversationNames = new Map()
const noNames = () => EMPTY_NAMES
const noRevision = () => 0

/** A history row; `forked` when its host says the chat is a fork, so its title follows the mark. */
export type MobileAgentHistorySession = AiVaultSession & {
  forked?: true
  isCurrentWorktree?: boolean
}

export type AgentHistoryScreenState =
  | { kind: 'loading' }
  | { kind: 'unsupported' }
  | { kind: 'error'; message: string }
  | {
      kind: 'ready'
      sessions: MobileAgentHistorySession[]
      issues: AiVaultScanIssue[]
    }

// Rows keep the scope paths they were scanned for, so a revisit filters them before worktree.ps lands.
export type AgentHistoryRead =
  | { kind: 'unsupported' }
  | {
      kind: 'ready'
      sessions: AiVaultSession[]
      issues: AiVaultScanIssue[]
      scopeFilterPaths: string[]
      activeWorktreePath: string | null
      // The status feed's association revision when the scan started; a later one makes these rows stale.
      associationRevision: number
    }

type ScanScope = { scopeFilterPaths: string[]; activeWorktreePath: string | null }

async function readAgentHistory(
  client: RpcClient,
  scope: AiVaultScope,
  scan: ScanScope,
  force: boolean,
  associationRevision: number
): Promise<AgentHistoryRead> {
  // Gate capability before calling RPC absent on older hosts.
  const statusReply = await agentHistoryCapabilityRead.request(client)
  const status = interpretOrThrowRefusalMessage(
    () => agentHistoryCapabilityRead.interpret(statusReply),
    translate('agentHistory.useAgentHistoryState.hostUnreachable', 'Unable to reach host')
  )
  if (!status.capabilities?.includes(MOBILE_AI_VAULT_CAPABILITY)) {
    return { kind: 'unsupported' }
  }
  const reply = await agentHistorySessionScan.request(client, {
    limit: MOBILE_AI_VAULT_SESSION_LIMIT,
    // Like desktop History: IDE transcripts continue in a new CLI conversation.
    includeAntigravityIdeSessions: true,
    force,
    // From the query's own scope key, so rows cached under Workspace are always Workspace-only ones.
    ...mobileAiVaultScanScopeArgs(scope, scan.scopeFilterPaths)
  })
  const result = interpretOrThrowRefusalMessage(
    () => agentHistorySessionScan.interpret(reply),
    translate('agentHistory.useAgentHistoryState.loadFailed', 'Unable to load agent threads')
  )
  return {
    kind: 'ready',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reader checks both containers; the rows stay the host's own records because `agent` is a vocabulary this client echoes back on resume. aivault-history-screen-listed `normal` records a full row: every member the cards and the resume path read unguarded.
    sessions: result.sessions as AiVaultSession[],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: same reader, same container check; the issue rows are the host's AiVaultScanIssue, classified by `kind` like desktop History (an unknown kind still reads as a notice).
    issues: result.issues as AiVaultScanIssue[],
    ...scan,
    associationRevision
  }
}

// Keyed by workspace and scope, not scan paths: those need worktree.ps, and a revisit paints before it lands.
// Initial/revisit loads reuse host's 15s cache; only explicit refresh sends force.
export function agentHistoryQuery(
  scan: ScanScope,
  force: boolean,
  startRevision: (scope: AiVaultScope) => number
) {
  return defineHostQuery({
    ...agentHistoryStorage,
    staleTime: 30_000,
    // No desktop signal for new transcripts, so foreground revalidates once older than 30 s.
    refetchOnWindowFocus: true,
    fetch: (client, _target, input: { scope: AiVaultScope }) =>
      readAgentHistory(client, input.scope, scan, force, startRevision(input.scope))
  })
}

export type MobileAgentHistoryStateParams = {
  hostId: string
  worktreeId: string
  worktrees: readonly Worktree[]
  // Distinguish unfetched worktree list from fetched-but-missing workspace; only first holds loading.
  worktreesLoaded: boolean
  reloadWorkspaceContext: () => void
  projectSetups?: readonly MobileAiVaultProjectSetup[]
}

export function useMobileAgentHistoryState(params: MobileAgentHistoryStateParams) {
  const t = useMobileTranslation()
  const { hostId, worktreeId, worktrees, worktreesLoaded, projectSetups, reloadWorkspaceContext } =
    params
  const { client, state: connState } = useWorkspaceClient(hostId)
  const forceReconnect = useForceReconnect()
  const queryClient = useQueryClient()
  const exec = useWorkspaceExecutionHost() ?? 'local'
  const [scope, setScope] = useState<AiVaultScope>('workspace')
  const [refreshing, setRefreshing] = useState(false)

  const activeWorktree = useMemo(
    () => worktrees.find((worktree) => worktree.worktreeId === worktreeId) ?? null,
    [worktrees, worktreeId]
  )
  const liveScan = useMemo(
    (): ScanScope => ({
      // Reuse host hint prefixes for client narrowing: host union only widens; All is not narrowed.
      scopeFilterPaths: deriveMobileAiVaultScopePaths(
        scope,
        activeWorktree,
        worktrees,
        projectSetups
      ),
      activeWorktreePath: activeWorktree?.path ?? null
    }),
    [scope, activeWorktree, worktrees, projectSetups]
  )
  // Subscribed before the query so the feed's stream opens ahead of the first read, on the page bridge as natively.
  const feed = useMemo(() => (client ? mobileStructuredSessionStatusFeed(client) : null), [client])
  const names = useSyncExternalStore(
    feed?.subscribe ?? subscribeToNothing,
    feed?.getNamingSnapshot ?? noNames,
    noNames
  )
  const associationRevision = useSyncExternalStore(
    feed?.subscribe ?? subscribeToNothing,
    feed?.getAssociationRevision ?? noRevision,
    noRevision
  )
  // The revision each scope's latest read started at, kept whether that read lands or fails.
  const startedRef = useRef(new Map<AiVaultScope, number>())
  const startRevision = useCallback(
    (forScope: AiVaultScope) => {
      const revision = feed?.getAssociationRevision() ?? 0
      startedRef.current.set(forScope, revision)
      return revision
    },
    [feed]
  )
  const historyQuery = useMemo(
    () => agentHistoryQuery(liveScan, false, startRevision),
    [liveScan, startRevision]
  )
  const target = useMemo(() => ({ exec, worktree: worktreeId }), [exec, worktreeId])
  const input = useMemo(() => ({ scope }), [scope])
  const host = useMemo(() => ({ hostId, client }), [hostId, client])
  // The host reads a scoped scan without paths as All, so only All runs before the worktree list names this workspace.
  const canScan = scope === 'all' || (worktreesLoaded && liveScan.scopeFilterPaths.length > 0)
  // Not gated on the connection: the query keeps its connected-edge watcher, and a read while down fails fast.
  const enabled = client !== null && canScan
  const result = useHostQuery(historyQuery, host, target, input, { enabled })
  const { data: read, error, isFetching, isRefetching, refetch } = result

  // A changed association moves rows between providers and chats: a scope whose last read started before it
  // reads again once nothing is out. Cached rows from an earlier visit carry their own start revision.
  const cachedRevision = read?.kind === 'ready' ? read.associationRevision : undefined
  useEffect(() => {
    const started = startedRef.current.get(scope) ?? cachedRevision
    const canRead = enabled && connState === 'connected'
    if (canRead && !isFetching && started !== undefined && started !== associationRevision) {
      void refetch()
    }
  }, [enabled, connState, isFetching, scope, cachedRevision, associationRevision, refetch])

  const onSelectScope = useCallback((nextScope: AiVaultScope) => {
    setScope(nextScope)
  }, [])

  const reloadScope = useCallback(() => {
    // Cached rows may cover fewer paths than the reload finds; stale ones are read again once it lands.
    const queryKey = ['orca', hostId, agentHistoryStorage.family, target]
    // An older scan finishing after invalidation would make the old paths look fresh again.
    void queryClient.cancelQueries({ queryKey })
    void queryClient.invalidateQueries({
      queryKey,
      refetchType: scope === 'all' ? 'active' : 'none'
    })
    reloadWorkspaceContext()
  }, [hostId, queryClient, reloadWorkspaceContext, scope, target])

  useEffect(() => {
    if (!client) {
      return
    }
    return subscribeSharedClientEvents(client, (event) => {
      if (
        event.type === 'worktreesChanged' ||
        event.type === 'reposChanged' ||
        (event.type === 'ready' && 'replayed' in event)
      ) {
        reloadScope()
      }
    })
  }, [client, reloadScope])

  const onRefresh = useCallback(async () => {
    if (!client || connState !== 'connected') {
      return
    }
    if (!canScan) {
      if (worktreesLoaded) {
        reloadScope()
      }
      return
    }
    setRefreshing(true)
    try {
      // force:true bypasses the host's 15s TTL and joins its inflight scan; a cached result would show no change.
      const forced = agentHistoryQuery(liveScan, true, startRevision)
      await readHostQueryLive(queryClient, forced, { hostId, client }, target, input, {
        replace: true
      })
    } catch (failure) {
      // The query keeps its rows; a newer read replacing this one is no failure.
      if (!(failure instanceof CancelledError)) {
        throw failure
      }
    } finally {
      setRefreshing(false)
    }
  }, [
    canScan,
    client,
    connState,
    hostId,
    input,
    liveScan,
    queryClient,
    reloadScope,
    startRevision,
    target,
    worktreesLoaded
  ])

  const retry = useMemo(
    () =>
      connectionRetryAction({
        hostId,
        needsReconnect: connState !== 'connected',
        forceReconnect,
        reload: canScan ? () => void refetch() : reloadScope
      }),
    [canScan, connState, forceReconnect, hostId, refetch, reloadScope]
  )

  // The section heading and each row's accessibility text share the same workspace decision.
  const resolveOwner = useMemo(
    () =>
      activeWorktree?.linkedSessionPaths?.length
        ? createAiVaultSessionWorktreeResolver({
            repos: [],
            worktrees: worktrees.map((row) => ({ ...row, id: row.worktreeId }))
          })
        : null,
    [activeWorktree, worktrees]
  )
  const screenState = useMemo((): AgentHistoryScreenState => {
    if (read?.kind === 'unsupported') {
      return read
    }
    if (read) {
      const sessions = read.sessions.map((session): MobileAgentHistorySession => {
        const id = session.structuredSession?.sessionId
        const note = id ? names.get(id) : undefined
        const title = note ? mobileChatShownName(names, note, session.agent) : null
        return title || note?.forkedFrom || resolveOwner
          ? {
              ...session,
              ...(resolveOwner
                ? { isCurrentWorktree: resolveOwner(session)?.worktreeId === worktreeId }
                : {}),
              ...(title ? { title } : {}),
              ...(note?.forkedFrom ? { forked: true } : {})
            }
          : session
      })
      return { kind: 'ready', issues: read.issues, sessions }
    }
    if (worktreesLoaded && !canScan) {
      return {
        kind: 'error',
        message: t('agentHistory.useAgentHistoryState.loadFailed', 'Unable to load agent threads')
      }
    }
    switch (hostScreenState({ data: read, error, isFetching }, connState)) {
      case 'empty-error':
        return {
          kind: 'error',
          message:
            error?.message ||
            t('agentHistory.useAgentHistoryState.loadFailed', 'Unable to load agent threads')
        }
      case 'empty-offline':
      case 'empty-connecting':
        if (connState !== 'connected') {
          return {
            kind: 'error',
            message: t('common.waitingForHost', 'Waiting for your computer…')
          }
        }
        return { kind: 'loading' }
      case 'data':
      case 'empty-loading':
        return { kind: 'loading' }
    }
  }, [
    read,
    names,
    error,
    isFetching,
    connState,
    canScan,
    worktreesLoaded,
    t,
    resolveOwner,
    worktreeId
  ])

  // Until worktree.ps names this workspace, the cached rows' own scope stands in for the live one.
  const shownScan = !(worktreesLoaded && canScan) && read?.kind === 'ready' ? read : liveScan

  const rowsAwaitWorktrees =
    read?.kind === 'ready' && connState === 'connected' && !canScan && !worktreesLoaded

  return {
    connState,
    scope,
    screenState,
    refreshing,
    // Shown rows are being re-read, or wait for the workspace list to be; feeds the header's refresh line.
    revalidating: (isRefetching || rowsAwaitWorktrees) && !refreshing,
    activeWorktreePath: shownScan.activeWorktreePath,
    scopeFilterPaths: shownScan.scopeFilterPaths,
    onSelectScope,
    onRefresh,
    readAt: result.dataUpdatedAt,
    retry
  }
}
