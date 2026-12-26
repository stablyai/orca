import { History } from 'lucide-react'
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
  useSyncExternalStore
} from 'react'
import {
  aiVaultAgentLabel,
  isAiVaultSessionResumableContent,
  type AiVaultSession
} from '#shared/ai-vault/contracts/ai-vault-types'
import { resolveAiVaultSearchSettings } from '#shared/ai-vault/search/ai-vault-search-settings'
import {
  aiVaultSearchQueryHasWords,
  aiVaultTitleMatchesTerms,
  aiVaultTitleSearchTerms
} from '#shared/ai-vault/search/ai-vault-search-title-match'
import {
  hasAiVaultSearchQueryOperators,
  splitAiVaultSearchQuery
} from '#shared/ai-vault/search/ai-vault-search-query-operators'
import { filterAiVaultSessions } from '#shared/ai-vault/session-display/ai-vault-session-filters'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import {
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { encodePaletteIdentity } from '#shared/palette-match/palette-ranking'
import { isWorktreePaletteQueryTooLarge } from '#shared/palette-match/worktree-palette-query-bounds'
import { getRepoHostIdentityForParts } from '#shared/repository/repo-host-identity'
import { expandPaletteFilterHostIds } from '@/components/cmd-j/palette-filter'
import { getPaletteHostBadge } from '@/components/cmd-j/palette-host-badge'
import { usePersistedAiVaultViewOptions } from '@/components/right-sidebar/ai-vault/scope/use-persisted-ai-vault-view-options'
import { highlightedSearchSnippet } from '@/components/right-sidebar/ai-vault/search/AiVaultSearchEvidence'
import {
  cachedAiVaultSessionsForHost,
  subscribeAiVaultSessionDeletions,
  subscribeAiVaultSessionResults
} from '@/lib/agent-session/history/ai-vault-session-result-cache'
import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { resolveWorktreeDisplayName } from '@/lib/workspace/display/worktree-default-display-name'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { isRuntimeHostKnownUnreachable } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { findLastVisitedLiveWorkspaceId } from '@/store/slices/ui/workspace-navigation-history'
import { useAppStoreFieldsWhen, useAppStoreKey } from '@/store/use-app-store-keys'
import {
  PaletteHostBadgeChip,
  PaletteLocationChip
} from '../rows/worktree-jump-palette-row-content'
import type { WorktreeJumpPaletteLocalState } from '../state/use-worktree-jump-palette-local-state'
import type { WorktreeJumpPaletteStoreState } from '../state/use-worktree-jump-palette-store-state'
import type { WorktreeJumpPaletteOpenTabs } from '../tabs/use-worktree-jump-palette-open-tabs'
import type { ExtraPaletteItem } from '../worktree-jump-palette-model'
import type { WorktreeJumpPaletteFilter } from './use-worktree-jump-palette-filter'
import { searchChats, MAX_CHAT_PROJECTS, type ChatMatch } from './palette-chat-search'
import { usePaletteChatWorkspaces, type ChatWorkspaceInput } from './use-palette-chat-workspaces'

type Input = Pick<
  WorktreeJumpPaletteLocalState,
  'openSession' | 'query' | 'scope' | 'taskSourceUrl'
> &
  Pick<
    WorktreeJumpPaletteStoreState,
    'visible' | 'settings' | 'runtimeEnvironments' | 'runtimeStatusByEnvironmentId'
  > &
  Pick<WorktreeJumpPaletteFilter, 'repoByHostIdentity' | 'hostOptions' | 'filterModel'> &
  Pick<WorktreeJumpPaletteOpenTabs, 'workspaceTabEntries' | 'otherWindowOverview'> &
  ChatWorkspaceInput

type SessionCheck = (session: AiVaultSession) => boolean
const NO_ITEMS: ExtraPaletteItem[] = []
const MAX_CHATS = 3
const SEARCH_DEBOUNCE_MS = 250

function useHistoryScope({
  visible,
  openSession,
  scope,
  settings,
  runtimeEnvironments,
  runtimeStatusByEnvironmentId,
  filter,
  filterModel
}: Input) {
  const hostId = useAppStoreFieldsWhen(
    visible && scope === 'all',
    [...workspaceOwnerKeys, 'worktreeNavHistory', 'worktreeNavHistoryIndex'],
    (state): ExecutionHostId | null => {
      const workspace =
        state.activeWorktreeId ??
        findLastVisitedLiveWorkspaceId(
          state.worktreeNavHistory,
          state.worktreeNavHistoryIndex,
          state
        )
      return workspace ? getResolvedExecutionHostIdForWorktree(state, workspace) : 'local'
    },
    null
  )
  const profile = useAppStoreKey('activeOrcaProfileId')
  const { agents, searchSort, sort } = usePersistedAiVaultViewOptions()
  const { enabled, historyDays } = resolveAiVaultSearchSettings(settings)
  const host = parseRoutableExecutionHostId(hostId)
  const runtime =
    host?.kind === 'runtime'
      ? runtimeEnvironments.find((environment) => environment.id === host.environmentId)
      : null
  const pairing = runtime?.pairingRevision ?? runtime?.createdAt
  const snapshot = runtime ? runtimeStatusByEnvironmentId.get(runtime.id)?.snapshot : undefined
  // Web can verify a restarted runtime before its catalog row catches up.
  const verifiedRuntimeId =
    snapshot?.verification === 'verified' &&
    snapshot.transport === 'ready' &&
    !snapshot.retired &&
    snapshot.environmentId === runtime?.id &&
    snapshot.pairingRevision === pairing
      ? snapshot.status?.runtimeId
      : undefined
  const runtimeId = verifiedRuntimeId ?? runtime?.runtimeId
  const allowed =
    host &&
    host.kind !== 'ssh' &&
    (host.kind === 'local' || (runtime && !isRuntimeHostKnownUnreachable(snapshot)))
  // Hiding the active computer cancels a search without changing who can receive it.
  const selected =
    !filter.hostIds.length ||
    (host &&
      expandPaletteFilterHostIds(filter.hostIds, filterModel.equivalentHostIdsById).includes(
        host.id
      ))
  // Never replay text across openings, hosts, runtime restarts or consent changes.
  const requestScope = useMemo(
    () =>
      openSession && allowed && hostId && agents.length
        ? {
            hostId,
            agents,
            searchSort,
            runtimeId,
            pairing,
            indexed: hostId !== 'local' || enabled,
            historyDays,
            profile
          }
        : null,
    [
      openSession,
      allowed,
      hostId,
      agents,
      searchSort,
      runtimeId,
      pairing,
      enabled,
      historyDays,
      profile
    ]
  )
  return { requestScope, selected, sort }
}

function eligibleChat(
  { session, snippet }: ChatMatch,
  agents: readonly AiVaultSession['agent'][],
  seen: ReadonlySet<string>
) {
  const chat = session.structuredSession
  return chat &&
    !seen.has(chat.sessionId) &&
    agents.includes(session.agent) &&
    !isBotGroupMemberSession(chat.sessionId) &&
    (snippet || isAiVaultSessionResumableContent(session))
    ? chat
    : null
}

function useChatHistorySearch(input: Input) {
  const { requestScope: scope, selected, sort } = useHistoryScope(input)
  const [edit, setEdit] = useState<{ query: string; scope: NonNullable<typeof scope> } | null>(null)
  const searchHistory = useCallback(
    (value: string) => {
      const query = value.trim()
      setEdit(
        selected &&
          scope &&
          query &&
          !isWorktreePaletteQueryTooLarge(query) &&
          aiVaultSearchQueryHasWords(query)
          ? { query, scope }
          : null
      )
    },
    [scope, selected]
  )
  const current =
    selected &&
    edit &&
    edit.scope === scope &&
    !input.taskSourceUrl &&
    input.query.trim() === edit.query
      ? edit
      : null
  const { workspaces, workspaceHost, projectKeys } = usePaletteChatWorkspaces(
    input,
    current?.scope.hostId
  )
  // Input may arrive before the palette has loaded the searchable workspace list.
  const ready = workspaces.size > 0 && (!input.filter.repoIds.length || projectKeys.length > 0)
  const request = useMemo(
    () => (current && ready ? { ...current, projectKeys } : null),
    [current, ready, projectKeys]
  )
  const { workspaceTabEntries } = input
  const hostId = request?.scope.hostId
  const getOpenChatIds = useCallback(() => {
    const seen = new Set<string>()
    for (const { tab, worktree } of workspaceTabEntries) {
      if (
        hostId &&
        tab.contentType === 'agent-session' &&
        (workspaceHost(worktree) ?? tab.executionHostId) === hostId
      ) {
        seen.add(tab.entityId)
      }
    }
    return seen
  }, [workspaceTabEntries, workspaceHost, hostId])
  // Check live tabs and workspaces before paging, without restarting on activity.
  const hasEnoughChats = useEffectEvent(
    (matches: readonly ChatMatch[], isCurrent: SessionCheck) => {
      if (!request) {
        return true
      }
      const seen = getOpenChatIds()
      let count = 0
      for (const match of matches) {
        const chat = eligibleChat(match, request.scope.agents, seen)
        if (chat && workspaces.has(chat.workspaceId) && isCurrent(match.session)) {
          seen.add(chat.sessionId)
          count++
          if (count === MAX_CHATS) {
            return true
          }
        }
      }
      return false
    }
  )
  const [page, setPage] = useState<{
    request: NonNullable<typeof request>
    matches: ChatMatch[]
    titleTerms: string[]
    deleted: readonly SessionCheck[]
    isCurrent: SessionCheck
  } | null>(null)
  useEffect(() => {
    if (!request) {
      return
    }
    let cancelled = false
    // A deletion can precede the indexed reply or React committing the updated list.
    let deleted: SessionCheck[] = []
    const isCurrent: SessionCheck = (session) =>
      !cancelled && !deleted.some((matches) => matches(session))
    const unsubscribe = subscribeAiVaultSessionDeletions((matches) => {
      const next = [...deleted, matches]
      deleted = next
      setPage((current) => (current?.request === request ? { ...current, deleted: next } : current))
    })
    const timer = setTimeout(() => {
      void searchChats(
        request.query,
        request.scope,
        request.projectKeys,
        () => cancelled,
        (matches) => hasEnoughChats(matches, isCurrent)
      )
        .then((matches) => {
          if (!cancelled && matches) {
            const titleTerms = hasAiVaultSearchQueryOperators(
              splitAiVaultSearchQuery(request.query)
            )
              ? []
              : aiVaultTitleSearchTerms(request.query)
            setPage({ request, matches, titleTerms, deleted, isCurrent })
          }
        })
        .catch(() => {})
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      cancelled = true
      unsubscribe()
      clearTimeout(timer)
    }
  }, [request])

  const activePage =
    page && page.request === request && input.otherWindowOverview !== null ? page : null
  return { activePage, searchHistory, sort, workspaces, getOpenChatIds }
}

export function usePaletteChatHistory(input: Input) {
  const { activePage, searchHistory, sort, workspaces, getOpenChatIds } =
    useChatHistorySearch(input)
  const { repoByHostIdentity, hostOptions } = input
  const cached = useSyncExternalStore(subscribeAiVaultSessionResults, () =>
    activePage?.titleTerms.length
      ? cachedAiVaultSessionsForHost(activePage.request.scope.hostId)
      : null
  )
  const chatHistoryItems = useMemo(() => {
    if (!activePage || (!activePage.matches.length && !cached?.length)) {
      return NO_ITEMS
    }
    const { hostId, agents, pairing } = activePage.request.scope
    const seen = getOpenChatIds()
    const items: ExtraPaletteItem[] = []
    let hasVisibleSnippet = false
    const append = (match: ChatMatch, fromCache = false) => {
      const { session, snippet } = match
      const chat = eligibleChat(match, agents, seen)
      if (!chat || activePage.deleted.some((matches) => matches(session))) {
        return
      }
      const workspace = workspaces.get(chat.workspaceId)
      if (!workspace) {
        return
      }
      seen.add(chat.sessionId)
      hasVisibleSnippet = hasVisibleSnippet || Boolean(snippet)
      const repo = repoByHostIdentity.get(getRepoHostIdentityForParts(workspace.repoId, hostId))
      const id = encodePaletteIdentity(['chat-history', hostId, chat.sessionId])
      items.push({
        id,
        type: 'extra',
        sourceId: 'chat-history',
        result: {
          id,
          order: items.length,
          rank: null,
          qualityClass: null,
          titleRanges: [],
          title: session.title.trim() || aiVaultAgentLabel(session.agent),
          lastActiveAt: Date.parse(session.updatedAt ?? session.modifiedAt) || null,
          leading: <History className="size-3.5 text-muted-foreground" aria-hidden="true" />,
          line: snippet ? (
            <bdi className="[&_mark]:bg-accent [&_mark]:text-accent-foreground">
              {highlightedSearchSnippet(snippet)}
            </bdi>
          ) : null,
          trailing: (
            <>
              <PaletteHostBadgeChip
                badge={getPaletteHostBadge(hostId, hostOptions, hostId !== 'local')}
              />
              <PaletteLocationChip
                repoName={repo?.displayName ?? ''}
                repoRanges={[]}
                repoColor={repo?.badgeColor}
                worktreeName={resolveWorktreeDisplayName(workspace)}
                worktreeRanges={[]}
              />
            </>
          ),
          onSelect: () => {
            if (
              !activePage.isCurrent(session) ||
              (fromCache && !cachedAiVaultSessionsForHost(hostId).includes(session))
            ) {
              return
            }
            void activateAiVaultStructuredSession(session)
          }
        }
      })
    }
    for (const match of activePage.matches) {
      append(match)
      if (items.length === MAX_CHATS) {
        return items
      }
    }
    if (!hasVisibleSnippet && cached?.length) {
      const titles = cached.filter(
        (session) =>
          session.structuredSession &&
          session.executionHostId === hostId &&
          (hostId === 'local' ||
            (pairing !== undefined && session.hostPairingRevision === pairing)) &&
          aiVaultTitleMatchesTerms(session.title, activePage.titleTerms)
      )
      // The history sorter merges scopes. Its free-text filter would also search previews.
      for (const session of filterAiVaultSessions(titles, {
        query: '',
        agents,
        scope: 'all',
        sort,
        activeWorktreePaths: [],
        hideEmptySessions: true
      })) {
        append({ session }, true)
        if (items.length === MAX_CHATS) {
          break
        }
      }
    }
    return items
  }, [activePage, cached, sort, workspaces, getOpenChatIds, repoByHostIdentity, hostOptions])
  const chatProjectLimit =
    activePage?.request.scope.indexed && activePage.request.projectKeys.length > MAX_CHAT_PROJECTS
      ? MAX_CHAT_PROJECTS
      : null
  return { chatHistoryItems, searchHistory, chatProjectLimit }
}
