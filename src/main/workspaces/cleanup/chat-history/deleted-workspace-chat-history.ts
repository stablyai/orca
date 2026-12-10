import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import {
  AI_VAULT_SCOPE_PATHS_MAX_COUNT,
  type AiVaultAgent,
  type AiVaultSession
} from '../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { WORKSPACE_CLEANUP_RULE_GRACE_MS } from '../../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { deleteHostAiVaultSessionsPermanently } from '../../../ai-vault/deletion/host-session-delete'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { readListedFolders, readWorkspaceParents } from './deleted-workspace-folders'
import {
  sweepGoneWorkspaceFolderGroups,
  type ChatHistorySweepResult,
  type GoneFolderGroupKeptCounts
} from './gone-workspace-folder-groups'
import {
  forgetHostNativeChats,
  listHostNativeChats,
  nativeChatWorkspaceFolder
} from './deleted-workspace-native-chats'
import { isChatStillIdleInGoneFolder } from './transcript-last-cwd'
import { checkCodexRolloutStillIdleInGoneFolder } from './codex-rollout-last-cwd'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import {
  createCodexRolloutDeleteKeptCounts,
  deleteCodexRolloutsPermanently,
  type CodexRolloutDeleteKeptCounts
} from '../../../codex/history/cleanup/codex-rollout-permanent-delete'
import { listHostCodexRolloutHomes } from '../../../codex/history/cleanup/codex-host-rollout-homes'
import { createCodexRolloutHistoryReferencesClient } from '../../../codex/history/cleanup/codex-rollout-history-references-client'
import {
  createCodexWriterLockSession,
  prepareCodexRolloutWriterLocks
} from '../../../codex/history/cleanup/codex-rollout-writer-lock'
import { createCodexRolloutStateReconciler } from '../../../codex/history/cleanup/codex-rollout-state-reconciliation'
import { createHostChatHistorySessionLister } from '../../../codex/history/cleanup/codex-archived-rollout-discovery'
import {
  buildChatHistorySweepSummary,
  logChatHistorySweepSummary,
  type ChatHistorySweepKeptCounts,
  type ChatHistorySweepSummary
} from './chat-history-sweep-summary'

export type { ChatHistorySweepKeptCounts, ChatHistorySweepResult, ChatHistorySweepSummary }
export type ChatHistorySweepParts = {
  transcripts: ChatHistorySweepResult
  orcaChats: ChatHistorySweepResult
  resumeAfter?: string
}
export type ChatHistorySweepOptions = Pick<ChatHistorySweepDeps, 'resumeAfter' | 'budgetEndsAt'>
export type ChatHistoryTarget = Pick<AiVaultSession, 'agent' | 'filePath'>

type SweptSession = Pick<
  AiVaultSession,
  'agent' | 'filePath' | 'cwd' | 'modifiedAt' | 'executionHostId'
>

export type ChatHistorySweepDeps = {
  store: RuntimeStore
  now: number
  signal?: AbortSignal
  listSessions: (scopePaths: string[], signal?: AbortSignal) => Promise<SweptSession[]>
  deleteSessions: (
    targets: ChatHistoryTarget[],
    shouldDelete: (target: ChatHistoryTarget) => Promise<boolean>,
    stillGone: () => Promise<boolean>
  ) => Promise<ChatHistorySweepResult>
  listNativeChats?: () => readonly AgentSessionRecord[]
  forgetNativeChats?: (
    chats: AgentSessionRecord[],
    shouldForget: (chat: AgentSessionRecord) => Promise<boolean>
  ) => Promise<ChatHistorySweepResult>
  isEnabled: () => boolean
  isOrcaChatsEnabled?: () => boolean
  codexKept?: CodexRolloutDeleteKeptCounts
  prepareTargets?: (targets: readonly ChatHistoryTarget[]) => Promise<void>
  onSummary?: (summary: ChatHistorySweepSummary) => void
  resumeAfter?: string
  budgetEndsAt?: number
  botsRoot?: string | null
}

const SWEPT_AGENTS: ReadonlySet<AiVaultAgent> = new Set(['claude', 'codex'])

function classifySession(
  session: SweptSession,
  now: number
): 'sweepable' | 'idleGrace' | 'ignored' {
  if (
    normalizeExecutionHostId(session.executionHostId) !== LOCAL_EXECUTION_HOST_ID ||
    !SWEPT_AGENTS.has(session.agent) ||
    parseWslUncPath(session.filePath)
  ) {
    return 'ignored'
  }
  const modifiedAt = Date.parse(session.modifiedAt)
  return !Number.isFinite(modifiedAt) || now - modifiedAt < WORKSPACE_CLEANUP_RULE_GRACE_MS
    ? 'idleGrace'
    : 'sweepable'
}

async function listInScope(
  deps: ChatHistorySweepDeps,
  scopePaths: string[]
): Promise<SweptSession[]> {
  const sessions = new Map<string, SweptSession>()
  for (let start = 0; start < scopePaths.length; start += AI_VAULT_SCOPE_PATHS_MAX_COUNT) {
    deps.signal?.throwIfAborted()
    const batch = scopePaths.slice(start, start + AI_VAULT_SCOPE_PATHS_MAX_COUNT)
    for (const { agent, filePath, cwd, modifiedAt, executionHostId } of await deps.listSessions(
      batch,
      deps.signal
    )) {
      sessions.set(filePath, { agent, filePath, cwd, modifiedAt, executionHostId })
    }
  }
  return [...sessions.values()]
}

/** Deletes Orca chats and transcripts whose Orca workspace folder is gone. */
export async function sweepDeletedWorkspaceChatHistory(
  deps: ChatHistorySweepDeps
): Promise<ChatHistorySweepParts> {
  const result: ChatHistorySweepResult = { deleted: 0, failed: 0, freedBytes: 0 }
  const foldersStarted = performance.now()
  const listed = await readListedFolders(deps.store, deps.signal, deps.botsRoot)
  if (!listed.complete) {
    console.info('[workspace-cleanup] Chat history sweep skipped: listed folders incomplete')
    return deps.resumeAfter
      ? { transcripts: result, orcaChats: result, resumeAfter: deps.resumeAfter }
      : { transcripts: result, orcaChats: result }
  }
  const parents = await readWorkspaceParents(deps.store, listed, deps.signal, deps.botsRoot)
  if (parents.ids.size === 0) {
    if (deps.isEnabled()) {
      console.info('[workspace-cleanup] Chat history sweep skipped: no workspace parent folders')
    }
    return { transcripts: result, orcaChats: result }
  }
  const foldersMs = performance.now() - foldersStarted
  // Run Orca chats first so a long transcript pass cannot starve them.
  const { listNativeChats, forgetNativeChats, isOrcaChatsEnabled } = deps
  const nativeChats =
    listNativeChats && forgetNativeChats && isOrcaChatsEnabled?.()
      ? await sweepGoneWorkspaceFolderGroups(
          {
            store: deps.store,
            signal: deps.signal,
            listed,
            parentIds: parents.ids,
            botsRoot: deps.botsRoot,
            isEnabled: isOrcaChatsEnabled
          },
          listNativeChats().flatMap((record) => {
            const path = nativeChatWorkspaceFolder(record, deps.now, parents.botsRootPaths)
            return path ? [{ path, chat: record }] : []
          }),
          (_key, chats, stillGone) => forgetNativeChats(chats, stillGone)
        )
      : result
  const groupKept: GoneFolderGroupKeptCounts = {
    stillExists: 0,
    notInParent: 0,
    listedClaim: 0,
    stillAllowedFalse: 0
  }
  const kept = { idleGrace: 0, resumedElsewhere: 0, unreadable: 0 }
  const scope = { ...deps, listed, parentIds: parents.ids, kept: groupKept }
  const listStarted = performance.now()
  const sessions = deps.isEnabled() ? await listInScope(deps, parents.scopePaths) : []
  const listMs = Math.round(foldersMs + (performance.now() - listStarted))
  const transcriptsStarted = performance.now()
  const candidates: { path: string; chat: ChatHistoryTarget }[] = []
  for (const session of sessions) {
    if (!session.cwd) {
      continue
    }
    const status = classifySession(session, deps.now)
    if (status === 'sweepable') {
      candidates.push({
        path: session.cwd,
        chat: { agent: session.agent, filePath: session.filePath }
      })
    } else if (status === 'idleGrace') {
      kept.idleGrace += 1
    }
  }
  const transcripts = await sweepGoneWorkspaceFolderGroups(
    scope,
    candidates,
    (key, targets, stillGone) =>
      deps.deleteSessions(
        targets,
        async (target) => {
          if (target.agent === 'codex') {
            const verdict = await checkCodexRolloutStillIdleInGoneFolder(
              target.filePath,
              key,
              Date.now()
            )
            if (verdict !== 'eligible') {
              kept[verdict] += 1
              return false
            }
            if (!(await stillGone())) {
              groupKept.stillAllowedFalse += 1
              return false
            }
            return true
          }
          return (
            (await isChatStillIdleInGoneFolder(target.filePath, key, Date.now())) && stillGone()
          )
        },
        stillGone
      ),
    deps.prepareTargets ? (groups) => deps.prepareTargets?.(groups.flat()) : undefined
  )
  const transcriptsMs = Math.round(performance.now() - transcriptsStarted)
  if (deps.isEnabled()) {
    const summary = buildChatHistorySweepSummary({
      listed: sessions.length,
      transcripts,
      groupKept,
      ...kept,
      codexKept: deps.codexKept,
      listMs,
      transcriptsMs
    })
    ;(deps.onSummary ?? logChatHistorySweepSummary)(summary)
  }
  return transcripts.resumeAfter
    ? { transcripts, orcaChats: nativeChats, resumeAfter: transcripts.resumeAfter }
    : { transcripts, orcaChats: nativeChats }
}

/** The explicit backfill / sweep against this host's real session history. */
export function deleteChatHistoryOfDeletedWorkspaces(
  store: RuntimeStore,
  signal: AbortSignal,
  onlyOrcaChats?: ReadonlySet<string>,
  options?: ChatHistorySweepOptions
): Promise<ChatHistorySweepParts> {
  const references = createCodexRolloutHistoryReferencesClient(signal)
  const writerLocks = createCodexWriterLockSession()
  const reconciler = createCodexRolloutStateReconciler()
  const codexKept = createCodexRolloutDeleteKeptCounts()
  const listCodexHomes = () => listHostCodexRolloutHomes(store.getSettings())
  const now = Date.now()
  return sweepDeletedWorkspaceChatHistory({
    store,
    now,
    signal,
    ...options,
    codexKept,
    prepareTargets: (targets) =>
      prepareCodexRolloutWriterLocks(writerLocks, targets, listCodexHomes, signal),
    listSessions: createHostChatHistorySessionLister(listCodexHomes, now),
    deleteSessions: async (targets, shouldDelete, stillGone) => {
      const isCodex = (target: ChatHistoryTarget): boolean => target.agent === 'codex'
      const others = targets.filter((target) => !isCodex(target))
      const codex = targets.filter(isCodex)
      const empty: ChatHistorySweepResult = { deleted: 0, failed: 0, freedBytes: 0 }
      const swept =
        others.length > 0
          ? await deleteHostAiVaultSessionsPermanently(others, shouldDelete, signal)
          : empty
      const rollouts =
        codex.length > 0
          ? await deleteCodexRolloutsPermanently(
              codex,
              shouldDelete,
              listCodexHomes,
              references,
              stillGone,
              { referenceScope: 'backfill', writerLocks, reconciler, kept: codexKept, signal }
            )
          : empty
      return {
        deleted: swept.deleted + rollouts.deleted,
        failed: swept.failed + rollouts.failed,
        freedBytes: swept.freedBytes + rollouts.freedBytes,
        ...(rollouts.codexReconciliation
          ? { codexReconciliation: rollouts.codexReconciliation }
          : {})
      }
    },
    listNativeChats: onlyOrcaChats
      ? () => listHostNativeChats().filter((chat) => onlyOrcaChats.has(chat.sessionId))
      : listHostNativeChats,
    forgetNativeChats: forgetHostNativeChats,
    isEnabled: () =>
      !onlyOrcaChats && store.getSettings().deleteAgentTranscriptsWithWorkspace === true,
    isOrcaChatsEnabled: () => store.getSettings().deleteOrcaChatsWithWorkspace === true
  }).finally(async () => {
    try {
      await references.save()
    } finally {
      await references.close()
    }
  })
}
