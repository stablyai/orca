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
import { listAiVaultSessions } from '../../../ai-vault/listing/cached-session-list'
import { deleteHostAiVaultSessionsPermanently } from '../../../ai-vault/deletion/host-session-delete'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { readListedFolders, readWorkspaceParents } from './deleted-workspace-folders'
import {
  sweepGoneWorkspaceFolderGroups,
  type ChatHistorySweepResult,
  type GoneFolderKeptReason
} from './gone-workspace-folder-groups'
import {
  forgetHostNativeChats,
  listHostNativeChats,
  nativeChatWorkspaceFolder
} from './deleted-workspace-native-chats'
import { checkChatStillIdleInGoneFolder } from './transcript-last-cwd'
import { checkCodexRolloutStillIdleInGoneFolder } from './codex-rollout-last-cwd'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import {
  deleteCodexRolloutsPermanently,
  type CodexRolloutDeleteKeptReason
} from '../../../codex/history/cleanup/codex-rollout-permanent-delete'
import { listHostCodexRolloutHomes } from '../../../codex/history/cleanup/codex-host-rollout-homes'
import { createCodexRolloutHistoryReferencesClient } from '../../../codex/history/cleanup/codex-rollout-history-references-client'
import { createCodexWriterLockSweepState } from '../../../codex/history/cleanup/codex-rollout-writer-lock'

export type { ChatHistorySweepResult }

export type ChatHistorySweepKeptReason =
  | GoneFolderKeptReason
  | CodexRolloutDeleteKeptReason
  | 'unsupportedAgent'
  | 'idleGrace'
  | 'resumedElsewhere'

export type NoteChatHistoryKept = (reason: ChatHistorySweepKeptReason, count?: number) => void

/** Each part under its own setting; a part that is off reports nothing deleted. */
export type ChatHistorySweepParts = {
  transcripts: ChatHistorySweepResult
  orcaChats: ChatHistorySweepResult
}

export type ChatHistoryTarget = Pick<AiVaultSession, 'agent' | 'filePath'>

type SweptSession = Pick<
  AiVaultSession,
  'agent' | 'filePath' | 'cwd' | 'modifiedAt' | 'executionHostId'
>

export type ChatHistorySweepDeps = {
  store: RuntimeStore
  now: number
  signal?: AbortSignal
  /** Sessions whose cwd is inside one of `scopePaths`, at most AI_VAULT_SCOPE_PATHS_MAX_COUNT of them. */
  listSessions: (scopePaths: string[], signal?: AbortSignal) => Promise<AiVaultSession[]>
  /**
   * `shouldDelete` runs right before each removal, after any earlier removal in the batch;
   * `stillGone` is its cheap part (setting, rows, folder) for a last check nearest the unlink.
   */
  deleteSessions: (
    targets: ChatHistoryTarget[],
    shouldDelete: (target: ChatHistoryTarget) => Promise<boolean>,
    stillGone: () => Promise<boolean>,
    noteKept?: NoteChatHistoryKept
  ) => Promise<ChatHistorySweepResult>
  /** Orca's own chats on this host; absent sweeps none. */
  listNativeChats?: () => readonly AgentSessionRecord[]
  /** `shouldForget` runs right before each chat's deletion. */
  forgetNativeChats?: (
    chats: AgentSessionRecord[],
    shouldForget: (chat: AgentSessionRecord) => Promise<boolean>
  ) => Promise<ChatHistorySweepResult>
  /** Claude Code and Codex transcripts; read before each deletion, as the user may turn it off mid-scan. */
  isEnabled: () => boolean
  /** Orca's own chats, under their own setting; absent means off. */
  isOrcaChatsEnabled?: () => boolean
}

/**
 * Agents whose transcripts record the cwd on every message (Claude) or turn (Codex), so a chat
 * resumed in another workspace shows it. Agents that record it once (Pi, OMP, Copilot, Cursor)
 * can't prove that and are kept.
 */
const SWEPT_AGENTS: ReadonlySet<AiVaultAgent> = new Set(['claude', 'codex'])

function classifySessionForSweep(
  session: SweptSession,
  now: number
): 'eligible' | 'unsupportedAgent' | 'idleGrace' {
  if (
    !session.cwd ||
    normalizeExecutionHostId(session.executionHostId) !== LOCAL_EXECUTION_HOST_ID ||
    !SWEPT_AGENTS.has(session.agent) ||
    // A WSL distro's history is its own to clean, and reading it can boot the distro.
    parseWslUncPath(session.filePath)
  ) {
    return 'unsupportedAgent'
  }
  const modifiedAt = Date.parse(session.modifiedAt)
  // Recently written history may belong to a workspace still in use or being recreated.
  if (!Number.isFinite(modifiedAt) || now - modifiedAt < WORKSPACE_CLEANUP_RULE_GRACE_MS) {
    return 'idleGrace'
  }
  return 'eligible'
}

function formatKeptCounts(counts: Partial<Record<ChatHistorySweepKeptReason, number>>): string {
  const entries = Object.entries(counts).filter(([, count]) => count > 0)
  return entries.length > 0
    ? `{${entries.map(([reason, count]) => `${reason}:${count}`).join(',')}}`
    : '{none}'
}

/** Scope-only listing caps its paths, so a host with many workspace directories lists in batches. */
async function listInScope(
  deps: ChatHistorySweepDeps,
  scopePaths: string[]
): Promise<SweptSession[]> {
  // Only the fields the sweep reads: a batch's full rows (previews, titles) are let go right away.
  const sessions = new Map<string, SweptSession>()
  for (let start = 0; start < scopePaths.length; start += AI_VAULT_SCOPE_PATHS_MAX_COUNT) {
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

/** Deletes Orca chats and, under their own setting, transcripts whose Orca workspace folder is gone, however the workspace was deleted. */
export async function sweepDeletedWorkspaceChatHistory(
  deps: ChatHistorySweepDeps
): Promise<ChatHistorySweepParts> {
  const result: ChatHistorySweepResult = { deleted: 0, failed: 0, freedBytes: 0 }
  const listed = await readListedFolders(deps.store)
  // A listed path whose symlinks couldn't be followed could protect any folder: prove nothing.
  if (!listed.complete) {
    console.info('[workspace-cleanup] Chat history sweep skipped: listedFoldersIncomplete')
    return { transcripts: result, orcaChats: result }
  }
  const parents = await readWorkspaceParents(deps.store, listed)
  if (parents.ids.size === 0) {
    console.info('[workspace-cleanup] Chat history sweep skipped: noWorkspaceParents')
    return { transcripts: result, orcaChats: result }
  }
  const scope = { ...deps, listed, parentIds: parents.ids }
  const transcriptsEnabled = deps.isEnabled()
  const sessions = transcriptsEnabled ? await listInScope(deps, parents.scopePaths) : []
  const keptCounts: Partial<Record<ChatHistorySweepKeptReason, number>> = {}
  const noteKept: NoteChatHistoryKept = (reason, count = 1) => {
    if (count > 0) {
      keptCounts[reason] = (keptCounts[reason] ?? 0) + count
    }
  }
  const eligibleSessions: { path: string; chat: ChatHistoryTarget }[] = []
  for (const session of sessions) {
    const verdict = classifySessionForSweep(session, deps.now)
    if (verdict === 'eligible' && session.cwd) {
      eligibleSessions.push({
        path: session.cwd,
        chat: { agent: session.agent, filePath: session.filePath }
      })
    } else {
      noteKept(verdict === 'eligible' ? 'unsupportedAgent' : verdict)
    }
  }
  const groupStats = { goneFolderGroups: 0, noteKept }
  const transcripts = await sweepGoneWorkspaceFolderGroups(
    scope,
    // The recorded cwd only: cached scope aliases can describe an earlier symlink target.
    eligibleSessions,
    // Reading one transcript can take a while, so each is checked right before its own removal:
    // the slow transcript reads first, then the cheap folder and row checks nearest the rm.
    (key, targets, stillGone) =>
      deps.deleteSessions(
        targets,
        async (target) => {
          const verdict = await (
            target.agent === 'codex'
              ? checkCodexRolloutStillIdleInGoneFolder
              : checkChatStillIdleInGoneFolder
          )(target.filePath, key, Date.now())
          if (verdict !== 'eligible') {
            noteKept(verdict)
            return false
          }
          if (!(await stillGone())) {
            noteKept('changedDuringSweep')
            return false
          }
          return true
        },
        stillGone,
        noteKept
      ),
    groupStats
  )
  if (transcriptsEnabled) {
    console.info(
      `[workspace-cleanup] Chat history sweep finished: listed=${sessions.length} goneFolders=${groupStats.goneFolderGroups} deleted=${transcripts.deleted} failed=${transcripts.failed} freedBytes=${transcripts.freedBytes} kept=${formatKeptCounts(keptCounts)}`
    )
  }
  const { listNativeChats, forgetNativeChats, isOrcaChatsEnabled } = deps
  const nativeChats =
    listNativeChats && forgetNativeChats && isOrcaChatsEnabled?.()
      ? await sweepGoneWorkspaceFolderGroups(
          { ...scope, isEnabled: isOrcaChatsEnabled },
          listNativeChats().flatMap((record) => {
            const path = nativeChatWorkspaceFolder(record, deps.now)
            return path ? [{ path, chat: record }] : []
          }),
          (_key, chats, stillGone) => forgetNativeChats(chats, stillGone)
        )
      : result
  return { transcripts, orcaChats: nativeChats }
}

/** The sweep against this host's real session history: AI Vault's listing and its validated delete. */
export function deleteChatHistoryOfDeletedWorkspaces(
  store: RuntimeStore,
  signal: AbortSignal,
  onlyOrcaChats?: ReadonlySet<string>
): Promise<ChatHistorySweepParts> {
  // One fork index and writer-lock probe state shared across every gone folder in the sweep.
  const references = createCodexRolloutHistoryReferencesClient(signal)
  const lockSweepState = createCodexWriterLockSweepState()
  return sweepDeletedWorkspaceChatHistory({
    store,
    now: Date.now(),
    signal,
    listSessions: async (scopePaths, scanSignal) =>
      (
        await listAiVaultSessions(
          // Unlimited: a capped list would leave older sessions of deleted workspaces behind.
          { unlimited: true, scopePaths, scopeOnly: true },
          { signal: scanSignal }
        )
      ).sessions,
    deleteSessions: async (targets, shouldDelete, stillGone, noteKept) => {
      const isCodex = (target: ChatHistoryTarget): boolean => target.agent === 'codex'
      const others = targets.filter((target) => !isCodex(target))
      const codex = targets.filter(isCodex)
      const empty: ChatHistorySweepResult = { deleted: 0, failed: 0, freedBytes: 0 }
      const swept =
        others.length > 0 ? await deleteHostAiVaultSessionsPermanently(others, shouldDelete) : empty
      // AI Vault lists one name per rollout and refuses Codex deletes: links would bring it back.
      const rollouts =
        codex.length > 0
          ? await deleteCodexRolloutsPermanently(
              codex,
              shouldDelete,
              () => listHostCodexRolloutHomes(store.getSettings()),
              references,
              stillGone,
              noteKept,
              lockSweepState,
              signal
            )
          : empty
      return {
        deleted: swept.deleted + rollouts.deleted,
        failed: swept.failed + rollouts.failed,
        freedBytes: swept.freedBytes + rollouts.freedBytes
      }
    },
    // A retry of chats left for later lists no transcripts and checks only those chats.
    listNativeChats: onlyOrcaChats
      ? () => listHostNativeChats().filter((chat) => onlyOrcaChats.has(chat.sessionId))
      : listHostNativeChats,
    forgetNativeChats: forgetHostNativeChats,
    isEnabled: () =>
      !onlyOrcaChats && store.getSettings().deleteAgentTranscriptsWithWorkspace === true,
    isOrcaChatsEnabled: () => store.getSettings().deleteOrcaChatsWithWorkspace === true
  }).finally(async () => {
    await references.save()
    await references.close()
  })
}
