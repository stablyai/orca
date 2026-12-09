import { wslMappedDriveAnswers } from '../../../wsl/filesystem/wsl-mapped-drive-last-known'
import { isSafeCleanupPath } from './folder-presence'
import { realpath, stat } from 'node:fs/promises'
import { isAiVaultDeletableAgent } from '../../../../shared/ai-vault/contracts/ai-vault-session-deletion'
import {
  aiVaultHistoryAgents,
  isAiVaultAgent
} from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { WORKSPACE_CLEANUP_RULE_GRACE_MS } from '../../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { DeleteSessionIfUnchangedTarget } from '../../../ai-vault/deletion/session-delete-if-unchanged'
import { readAllWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import type { ChatHistoryCleanupAgentTotals } from '../../../telemetry/deleted-chats-telemetry'
import { recordTranscriptRemovalTotals } from './chat-history-cleanup-telemetry-builder'
import { readLastCodexRolloutCwd } from './codex-rollout-last-cwd'
import {
  deleteHostOtherAgentSessions,
  isOtherDeletableAgent,
  listSessionsInScope,
  readLiveSleepingClaims,
  type OtherAgentTarget
} from './deleted-workspace-other-agents'
import type { ChatHistorySweepDeps } from './deleted-workspace-chat-history'
import { readFolderWorkspaceCapturedSessions } from './deleted-workspace-tombstones'
import type {
  ChatHistorySweepResult,
  GoneFolderGroupKeptCounts
} from './gone-workspace-folder-groups'
import { listedCatalogRevision } from './listed-catalog-revision'
import { readLastRecordedCwd } from './transcript-last-cwd'

const CHUNK_SIZE = 25

function isPathInFolder(cwd: string, folder: string): boolean {
  const c = normalizeRuntimePathForComparison(cwd)
  const f = normalizeRuntimePathForComparison(folder)
  return c === f || c.startsWith(`${f}/`)
}

async function cwdInFolder(
  cwd: string | null | undefined,
  folderPath: string,
  realFolder: string | null
): Promise<boolean> {
  if (!cwd) {
    return false
  }
  if (isPathInFolder(cwd, folderPath) || (realFolder && isPathInFolder(cwd, realFolder))) {
    return true
  }
  const realCwd = await realpath(cwd).catch(() => null)
  return Boolean(
    realCwd &&
    (isPathInFolder(realCwd, folderPath) || (realFolder && isPathInFolder(realCwd, realFolder)))
  )
}

function readListedIds(store: RuntimeStore): Set<string> {
  const ids = new Set<string>([
    ...Object.keys(store.getAllWorktreeMeta()),
    ...Object.keys(readAllWorktreeMetaForHost(store, LOCAL_EXECUTION_HOST_ID))
  ])
  for (const fw of store.getFolderWorkspaces?.() ?? []) {
    ids.add(fw.id)
    ids.add(folderWorkspaceKey(fw.id))
  }
  return ids
}

export async function sweepDeletedFolderWorkspaceSessions(
  deps: ChatHistorySweepDeps,
  scope: { kept: GoneFolderGroupKeptCounts; maxDeletes: number },
  transcripts: ChatHistorySweepResult,
  agents: Record<'orcaChats' | 'claude' | 'codex' | 'otherAgents', ChatHistoryCleanupAgentTotals>,
  kept: { idleGrace: number; resumedElsewhere: number; unreadable: number; changedMidCheck: number }
): Promise<void> {
  const args = {
    ...deps,
    transcripts,
    agents,
    groupKept: scope.kept,
    kept,
    maxDeletes: scope.maxDeletes
  }
  if (!args.isEnabled() || args.signal?.aborted || args.transcripts.resumeAfter) {
    return
  }
  const entries = readFolderWorkspaceCapturedSessions(args.store, args.now)
  if (entries.length === 0) {
    return
  }
  let cachedListed: { revision: number | null; ids: Set<string> } | null = null
  const isListed = (workspaceId: string): boolean => {
    const revision = listedCatalogRevision(args.store)
    if (!cachedListed || revision === null || cachedListed.revision !== revision) {
      cachedListed = { revision, ids: readListedIds(args.store) }
    }
    return cachedListed.ids.has(workspaceId)
  }
  const wslMappedDrives = wslMappedDriveAnswers()
  const activeEntries = entries.filter(
    (entry) => !isListed(entry.workspaceId) && isSafeCleanupPath(entry.folderPath, wslMappedDrives)
  )
  if (activeEntries.length === 0) {
    return
  }
  const scopeSet = new Set<string>()
  const realFolders = new Map<string, string | null>()
  for (const entry of activeEntries) {
    scopeSet.add(entry.folderPath)
    if (!realFolders.has(entry.folderPath)) {
      const real = await realpath(entry.folderPath).catch(() => null)
      realFolders.set(entry.folderPath, real)
      if (real && isSafeCleanupPath(real, wslMappedDrives) && real !== entry.folderPath) {
        scopeSet.add(real)
      }
    }
  }
  const sessions = await listSessionsInScope(args.listSessions, [...scopeSet], args.signal)
  if (sessions.length === 0 || args.signal?.aborted) {
    return
  }
  // Map `${historyAgent}\0${sessionId}` -> matching folder tombstones.
  const capturedMap = new Map<string, typeof activeEntries>()
  for (const entry of activeEntries) {
    for (const pair of entry.capturedSessions) {
      if (!isAiVaultAgent(pair.agent)) {
        continue
      }
      for (const h of aiVaultHistoryAgents(pair.agent)) {
        const key = `${h}\0${pair.providerSessionId}`
        const list = capturedMap.get(key) ?? []
        list.push(entry)
        capturedMap.set(key, list)
      }
    }
  }
  const matchedByEntry = new Map<
    string,
    { entry: (typeof activeEntries)[number]; targets: OtherAgentTarget[] }
  >()
  for (const session of sessions) {
    if (
      !session.cwd ||
      !isSafeCleanupPath(session.cwd, wslMappedDrives) ||
      !isSafeCleanupPath(session.filePath, wslMappedDrives) ||
      session.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
      !isAiVaultDeletableAgent(session.agent) ||
      !session.sessionId?.trim()
    ) {
      continue
    }
    const candidates = capturedMap.get(`${session.agent}\0${session.sessionId.trim()}`)
    if (!candidates?.length) {
      continue
    }
    const modMs = Date.parse(session.modifiedAt)
    if (!Number.isFinite(modMs) || args.now - modMs < WORKSPACE_CLEANUP_RULE_GRACE_MS) {
      continue
    }
    for (const entry of candidates) {
      if (modMs > entry.removedAt) {
        continue
      }
      if (
        !(await cwdInFolder(
          session.cwd,
          entry.folderPath,
          realFolders.get(entry.folderPath) ?? null
        ))
      ) {
        continue
      }
      const group = matchedByEntry.get(entry.workspaceId) ?? { entry, targets: [] }
      group.targets.push({
        agent: session.agent,
        filePath: session.filePath,
        cwd: session.cwd,
        sessionId: session.sessionId,
        modifiedAt: session.modifiedAt
      })
      matchedByEntry.set(entry.workspaceId, group)
      break
    }
  }
  if (matchedByEntry.size === 0 || args.signal?.aborted) {
    return
  }
  const allMatched = [...matchedByEntry.values()].flatMap((g) => g.targets)
  if (args.prepareTargets) {
    await args.prepareTargets(allMatched)
  }
  const deleteOther = args.deleteOtherAgentSessions ?? deleteHostOtherAgentSessions
  for (const { entry, targets } of matchedByEntry.values()) {
    if (args.signal?.aborted || args.transcripts.deleted >= args.maxDeletes) {
      break
    }
    const realFolder = realFolders.get(entry.folderPath) ?? null
    const stillAllowed = async (): Promise<boolean> =>
      !args.signal?.aborted && args.isEnabled() && !isListed(entry.workspaceId)
    const legacy = targets.filter((t) => t.agent === 'claude' || t.agent === 'codex')
    const others = targets.filter((t) => isOtherDeletableAgent(t.agent))
    if (legacy.length > 0 && (await stillAllowed())) {
      const removed = await args.deleteSessions(
        legacy,
        async (target) => {
          if (!(await stillAllowed())) {
            args.groupKept.stillAllowedFalse += 1
            return false
          }
          const claims = readLiveSleepingClaims(args.store)
          const id = target.sessionId?.trim()
          if (
            claims.has(`path:${normalizeRuntimePathForComparison(target.filePath)}`) ||
            (id && claims.has(`id:${target.agent}\0${id}`))
          ) {
            args.kept.resumedElsewhere += 1
            return false
          }
          const stats = await stat(target.filePath).catch(() => null)
          if (!stats) {
            args.kept.unreadable += 1
            return false
          }
          if (
            args.now - stats.mtimeMs < WORKSPACE_CLEANUP_RULE_GRACE_MS ||
            stats.mtimeMs > entry.removedAt
          ) {
            args.kept.idleGrace += 1
            return false
          }
          const lastCwd =
            target.agent === 'codex'
              ? await readLastCodexRolloutCwd(target.filePath).catch(() => null)
              : await readLastRecordedCwd(target.filePath).catch(() => null)
          if (!(await cwdInFolder(lastCwd, entry.folderPath, realFolder))) {
            args.kept.resumedElsewhere += 1
            return false
          }
          return stillAllowed()
        },
        stillAllowed
      )
      recordTranscriptRemovalTotals(args.agents, legacy, removed)
      args.transcripts.deleted += removed.deleted
      args.transcripts.failed += removed.failed
      args.transcripts.freedBytes += removed.freedBytes
    }
    for (let i = 0; i < others.length; i += CHUNK_SIZE) {
      if (args.signal?.aborted || args.transcripts.deleted >= args.maxDeletes) {
        break
      }
      const chunk = others.slice(i, i + CHUNK_SIZE)
      if (!(await stillAllowed())) {
        args.groupKept.stillAllowedFalse += chunk.length
        continue
      }
      const claims = readLiveSleepingClaims(args.store)
      const batch: DeleteSessionIfUnchangedTarget[] = []
      for (const t of chunk) {
        if (!isOtherDeletableAgent(t.agent)) {
          continue
        }
        const id = t.sessionId?.trim()
        if (
          claims.has(`path:${normalizeRuntimePathForComparison(t.filePath)}`) ||
          (id && claims.has(`id:${t.agent}\0${id}`))
        ) {
          args.kept.resumedElsewhere += 1
          args.agents.otherAgents.kept += 1
          continue
        }
        batch.push({
          agent: t.agent,
          filePath: t.filePath,
          cwd: t.cwd ?? null,
          sessionId: t.sessionId ?? '',
          listedModifiedAt: t.modifiedAt ?? '',
          folderKey: entry.workspaceId,
          expectedFolderPath: entry.folderPath,
          removedAt: entry.removedAt
        })
      }
      if (batch.length === 0) {
        continue
      }
      try {
        const r = await deleteOther({ targets: batch, now: args.now, wslMappedDrives }, args.signal)
        recordTranscriptRemovalTotals(args.agents, batch, r)
        args.transcripts.deleted += r.deleted
        args.transcripts.failed += r.failed
        args.transcripts.freedBytes += r.freedBytes
        for (const k of [
          'idleGrace',
          'resumedElsewhere',
          'changedMidCheck',
          'unreadable'
        ] as const) {
          args.kept[k] += r.kept[k]
        }
      } catch (error) {
        if (args.signal?.aborted || (error instanceof Error && error.name === 'AbortError')) {
          throw error
        }
        console.warn('[workspace-cleanup] Folder-workspace chat history delete failed:', error)
        args.transcripts.failed += batch.length
      }
    }
  }
}
