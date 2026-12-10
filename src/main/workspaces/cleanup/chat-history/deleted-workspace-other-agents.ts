import { wslMappedDriveLetterForCheck } from '../../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import { refreshCleanupMappedDrives } from './cleanup-mapped-drive-refresh'
import {
  AI_VAULT_SCOPE_PATHS_MAX_COUNT,
  aiVaultHistoryAgents,
  isAiVaultAgent,
  type AiVaultAgent,
  type AiVaultSession
} from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { isAiVaultDeletableAgent } from '../../../../shared/ai-vault/contracts/ai-vault-session-deletion'
import { wslMappedDriveAnswers } from '../../../wsl/filesystem/wsl-mapped-drive-last-known'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { splitWorktreeId } from '../../../../shared/worktree/id'
import {
  deletedAiVaultCachePaths,
  invalidateDeletedAiVaultSessionPaths
} from '../../../ai-vault/deletion/host-session-delete'
import { deleteHostOpenCodeSession } from '../../../ai-vault/deletion/opencode-session-delete'
import type {
  DeleteSessionIfUnchangedAgent,
  DeleteSessionIfUnchangedTarget,
  DeleteSessionsIfUnchangedRequest,
  DeleteSessionsIfUnchangedResult
} from '../../../ai-vault/deletion/session-delete-if-unchanged'
import { deleteAiVaultSessionsIfUnchangedInBackground } from '../../../ai-vault/scan-service/session-scanner-background'
import { readAllWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import type {
  ChatHistorySweepResult,
  GoneFolderGroupKeptCounts
} from './gone-workspace-folder-groups'

export type SweptSession = Pick<
  AiVaultSession,
  'agent' | 'filePath' | 'cwd' | 'modifiedAt' | 'executionHostId'
> & { sessionId?: string }
export type OtherAgentTarget = Pick<AiVaultSession, 'agent' | 'filePath'> & {
  cwd?: string | null
  sessionId?: string
  modifiedAt?: string
}

export const isOtherDeletableAgent = (
  agent: AiVaultAgent
): agent is DeleteSessionIfUnchangedAgent =>
  agent !== 'claude' && agent !== 'codex' && isAiVaultDeletableAgent(agent)

export async function listSessionsInScope(
  listSessions: (scopePaths: string[], signal?: AbortSignal) => Promise<SweptSession[]>,
  scopePaths: string[],
  signal?: AbortSignal
): Promise<SweptSession[]> {
  const sessions = new Map<string, SweptSession>()
  for (let i = 0; i < scopePaths.length; i += AI_VAULT_SCOPE_PATHS_MAX_COUNT) {
    signal?.throwIfAborted()
    for (const s of await listSessions(
      scopePaths.slice(i, i + AI_VAULT_SCOPE_PATHS_MAX_COUNT),
      signal
    )) {
      const key = s.sessionId ? `${s.agent}\0${s.filePath}\0${s.sessionId}` : s.filePath
      sessions.set(key, {
        agent: s.agent,
        filePath: s.filePath,
        cwd: s.cwd,
        modifiedAt: s.modifiedAt,
        executionHostId: s.executionHostId,
        ...(s.sessionId ? { sessionId: s.sessionId } : {})
      })
    }
  }
  const result = [...sessions.values()]
  const failed = await refreshCleanupMappedDrives(
    result.flatMap((session) => [session.cwd, session.filePath])
  )
  return result.filter((session) =>
    [session.cwd, session.filePath].every((path) => {
      const letter = path ? wslMappedDriveLetterForCheck(path) : null
      return !letter || !failed.has(letter)
    })
  )
}

export function readLiveSleepingClaims(store: RuntimeStore): Set<string> {
  const claims = new Set<string>()
  const sleeping =
    store.getWorkspaceSession?.(LOCAL_EXECUTION_HOST_ID)?.sleepingAgentSessionsByPaneKey
  if (!sleeping) {
    return claims
  }
  const listedIds = new Set<string>([
    ...Object.keys(store.getAllWorktreeMeta()),
    ...Object.keys(readAllWorktreeMetaForHost(store, LOCAL_EXECUTION_HOST_ID)),
    ...(store.getFolderWorkspaces?.() ?? []).flatMap((fw) => [fw.id, folderWorkspaceKey(fw.id)])
  ])
  const listedRepoPaths = new Set(store.getRepos().map((repo) => repo.path))
  for (const record of Object.values(sleeping)) {
    const wtPath = splitWorktreeId(record.worktreeId)?.worktreePath
    if (
      !listedIds.has(record.worktreeId) &&
      (wtPath === undefined || !listedRepoPaths.has(wtPath))
    ) {
      continue
    }
    const id = record.providerSession.id.trim()
    if (id && isAiVaultAgent(record.agent)) {
      for (const h of aiVaultHistoryAgents(record.agent)) {
        claims.add(`id:${h}\0${id}`)
      }
    }
    if (record.providerSession.transcriptPath) {
      claims.add(`path:${normalizeRuntimePathForComparison(record.providerSession.transcriptPath)}`)
    }
  }
  return claims
}

const OTHER_AGENT_DELETE_CHUNK_SIZE = 25
const KEPT_KEYS = ['idleGrace', 'resumedElsewhere', 'changedMidCheck', 'unreadable'] as const

export async function deleteOtherAgentsInGoneFolder(args: {
  store: RuntimeStore
  folderKey: string
  targets: readonly OtherAgentTarget[]
  removedAt: number | undefined
  stillGone: () => Promise<boolean>
  groupKept: GoneFolderGroupKeptCounts
  kept: { idleGrace: number; resumedElsewhere: number; unreadable: number; changedMidCheck: number }
  deleteOtherAgentSessions?: (
    request: DeleteSessionsIfUnchangedRequest,
    signal?: AbortSignal
  ) => Promise<DeleteSessionsIfUnchangedResult>
  signal?: AbortSignal
}): Promise<ChatHistorySweepResult> {
  const result: ChatHistorySweepResult = { deleted: 0, failed: 0, freedBytes: 0 }
  if (args.targets.length === 0 || args.removedAt === undefined) {
    return result
  }
  const deleteOther = args.deleteOtherAgentSessions ?? deleteHostOtherAgentSessions
  for (let start = 0; start < args.targets.length; start += OTHER_AGENT_DELETE_CHUNK_SIZE) {
    if (args.signal?.aborted) {
      break
    }
    const chunk = args.targets.slice(start, start + OTHER_AGENT_DELETE_CHUNK_SIZE)
    if (!(await args.stillGone())) {
      args.groupKept.stillAllowedFalse += chunk.length
      continue
    }
    const claims = readLiveSleepingClaims(args.store)
    const batch: DeleteSessionIfUnchangedTarget[] = []
    for (const t of chunk) {
      if (!isOtherDeletableAgent(t.agent)) {
        continue
      }
      const modMs = t.modifiedAt ? Date.parse(t.modifiedAt) : Number.NaN
      if (Number.isFinite(modMs) && modMs > args.removedAt) {
        args.kept.idleGrace += 1
        continue
      }
      const id = t.sessionId?.trim()
      if (
        claims.has(`path:${normalizeRuntimePathForComparison(t.filePath)}`) ||
        (id && claims.has(`id:${t.agent}\0${id}`))
      ) {
        args.kept.resumedElsewhere += 1
        continue
      }
      batch.push({
        agent: t.agent,
        filePath: t.filePath,
        cwd: t.cwd ?? null,
        sessionId: t.sessionId ?? '',
        listedModifiedAt: t.modifiedAt ?? '',
        folderKey: args.folderKey,
        removedAt: args.removedAt
      })
    }
    if (batch.length === 0) {
      continue
    }
    try {
      const r = await deleteOther(
        { targets: batch, now: Date.now(), wslMappedDrives: wslMappedDriveAnswers() },
        args.signal
      )
      result.deleted += r.deleted
      result.failed += r.failed
      result.freedBytes += r.freedBytes
      for (const k of KEPT_KEYS) {
        args.kept[k] += r.kept[k]
      }
    } catch (error) {
      if (args.signal?.aborted || (error instanceof Error && error.name === 'AbortError')) {
        throw error
      }
      console.warn('[workspace-cleanup] Off-main chat history delete failed:', error)
      result.failed += batch.length
    }
  }
  return result
}

export async function deleteHostOtherAgentSessions(
  request: DeleteSessionsIfUnchangedRequest,
  signal?: AbortSignal
): Promise<DeleteSessionsIfUnchangedResult> {
  const [fileTargets, openCodeTargets] = [
    request.targets.filter((t) => t.agent !== 'opencode2'),
    request.targets.filter((t) => t.agent === 'opencode2')
  ]
  const kept = { idleGrace: 0, resumedElsewhere: 0, changedMidCheck: 0, unreadable: 0 }
  const addKept = (src: typeof kept): void => KEPT_KEYS.forEach((k) => void (kept[k] += src[k]))
  const deletedPaths: string[] = []
  let [deleted, failed, freedBytes] = [0, 0, 0]
  if (fileTargets.length > 0) {
    const r = await deleteAiVaultSessionsIfUnchangedInBackground(
      { ...request, targets: fileTargets },
      signal
    )
    ;[deleted, failed, freedBytes] = [r.deleted, r.failed, r.freedBytes]
    deletedPaths.push(...r.deletedPaths)
    addKept(r.kept)
  }
  // Revalidate each OpenCode row off-main immediately before dispatching its CLI delete.
  for (const ocTarget of openCodeTargets) {
    if (signal?.aborted) {
      break
    }
    const r = await deleteAiVaultSessionsIfUnchangedInBackground(
      { ...request, targets: [ocTarget], now: Date.now() },
      signal
    )
    addKept(r.kept)
    const verified = r.verifiedOpenCodeTargets?.[0]
    if (!verified || signal?.aborted) {
      continue
    }
    const res = await deleteHostOpenCodeSession({
      agent: verified.agent,
      filePath: verified.filePath,
      sessionId: verified.sessionId,
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      wslHomeDirs: [],
      extraDataDirs: request.rootOptions?.opencodeAccountDataDirs,
      signal
    })
    if (res.outcome === 'deleted') {
      deleted += 1
      deletedPaths.push(
        ...deletedAiVaultCachePaths(verified.agent, verified.filePath, verified.sessionId)
      )
    } else {
      failed += 1
    }
  }
  if (deletedPaths.length > 0) {
    await invalidateDeletedAiVaultSessionPaths(deletedPaths)
  }
  return { deleted, failed, freedBytes, kept, deletedPaths }
}
export {
  countOtherAgentsInGoneFolders,
  isLegacyTargetEligible
} from './deleted-workspace-agent-eligibility'
