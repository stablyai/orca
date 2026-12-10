import { wslMappedDriveAnswers } from '../../../wsl/filesystem/wsl-mapped-drive-last-known'
import { isSafeCleanupPath } from './folder-presence'
import { realpath } from 'node:fs/promises'
import { isAiVaultDeletableAgent } from '../../../../shared/ai-vault/contracts/ai-vault-session-deletion'
import {
  AI_VAULT_SCOPE_PATHS_MAX_COUNT,
  aiVaultHistoryAgents,
  isAiVaultAgent
} from '../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { WORKSPACE_CLEANUP_RULE_GRACE_MS } from '../../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { codexRolloutThreadId } from '../../../codex/history/cleanup/codex-rollout-names'
import { readAllWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import {
  listSessionsInScope,
  type OtherAgentTarget,
  type SweptSession
} from './deleted-workspace-other-agents'
import {
  isCwdInsideExistingFolder,
  type DeletedFolderCapturedSessionsEntry
} from './deleted-workspace-tombstones'

const sessionRevisions = new WeakMap<RuntimeStore, { value: number }>()

export function workspaceSessionRevision(store: RuntimeStore): number | null {
  if (typeof store.onWorkspaceSessionWritten !== 'function') {
    return null
  }
  const known = sessionRevisions.get(store)
  if (known) {
    return known.value
  }
  const counter = { value: 0 }
  store.onWorkspaceSessionWritten(() => {
    counter.value += 1
  })
  sessionRevisions.set(store, counter)
  return counter.value
}

export function readListedWorkspaceIdSet(store: RuntimeStore): Set<string> {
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

export function resolvedCapturedSessionId(
  target: Pick<OtherAgentTarget, 'agent' | 'filePath' | 'sessionId'>
): string | null {
  const explicit = target.sessionId?.trim()
  if (explicit) {
    return explicit
  }
  return target.agent === 'codex' ? codexRolloutThreadId(target.filePath) : null
}

export function isCapturedTargetClaimed(
  claims: ReadonlySet<string>,
  target: Pick<OtherAgentTarget, 'agent' | 'filePath' | 'sessionId'>
): boolean {
  const id = resolvedCapturedSessionId(target)
  return (
    claims.has(`path:${normalizeRuntimePathForComparison(target.filePath)}`) ||
    Boolean(id && claims.has(`id:${target.agent}\0${id}`))
  )
}

export type MatchedFolderSessions = {
  matchedByEntry: Map<
    string,
    { entry: DeletedFolderCapturedSessionsEntry; targets: OtherAgentTarget[] }
  >
  realFolders: Map<string, string | null>
  /** Set when the 64-path per-pass cap deferred remaining folder tombstones to the next sweep. */
  resumeAfter?: string
}

const FOLDER_CURSOR_PREFIX = '\uffff:folder:'

export async function collectMatchedFolderSessions(input: {
  activeEntries: readonly DeletedFolderCapturedSessionsEntry[]
  listSessions: (scopePaths: string[], signal?: AbortSignal) => Promise<SweptSession[]>
  now: number
  signal?: AbortSignal
  resumeAfter?: string
  budgetExpired: () => boolean
}): Promise<MatchedFolderSessions> {
  const matchedByEntry = new Map<
    string,
    { entry: DeletedFolderCapturedSessionsEntry; targets: OtherAgentTarget[] }
  >()
  const realFolders = new Map<string, string | null>()
  const wslMappedDrives = wslMappedDriveAnswers()
  const cursorId = input.resumeAfter?.startsWith(FOLDER_CURSOR_PREFIX)
    ? input.resumeAfter.slice(FOLDER_CURSOR_PREFIX.length)
    : undefined
  const ordered = [...input.activeEntries]
    .sort((a, b) => (a.workspaceId < b.workspaceId ? -1 : a.workspaceId > b.workspaceId ? 1 : 0))
    .filter((entry) => cursorId === undefined || entry.workspaceId > cursorId)
  // Cap folder scope paths to one inventory batch (64) per sweep pass; resume later entries via cursor.
  const scopeSet = new Set<string>()
  const scopedEntries: DeletedFolderCapturedSessionsEntry[] = []
  let resumeAfter: string | undefined
  for (const entry of ordered) {
    if (input.signal?.aborted || input.budgetExpired()) {
      return { matchedByEntry, realFolders }
    }
    if (!isSafeCleanupPath(entry.folderPath, wslMappedDrives)) {
      continue
    }
    const needPrimary = !scopeSet.has(entry.folderPath)
    let real = realFolders.get(entry.folderPath)
    if (real === undefined) {
      real =
        process.platform === 'win32' ? null : await realpath(entry.folderPath).catch(() => null)
      realFolders.set(entry.folderPath, real)
    }
    const needReal = Boolean(real && real !== entry.folderPath && !scopeSet.has(real))
    const needed = (needPrimary ? 1 : 0) + (needReal ? 1 : 0)
    if (scopeSet.size + needed > AI_VAULT_SCOPE_PATHS_MAX_COUNT && scopedEntries.length > 0) {
      resumeAfter = `${FOLDER_CURSOR_PREFIX}${scopedEntries.at(-1)!.workspaceId}`
      break
    }
    if (needPrimary) {
      scopeSet.add(entry.folderPath)
    }
    if (needReal && real) {
      scopeSet.add(real)
    }
    scopedEntries.push(entry)
  }
  if (scopeSet.size === 0 || input.signal?.aborted || input.budgetExpired()) {
    return { matchedByEntry, realFolders, ...(resumeAfter ? { resumeAfter } : {}) }
  }
  const sessions = await listSessionsInScope(input.listSessions, [...scopeSet], input.signal)
  if (sessions.length === 0 || input.signal?.aborted) {
    return { matchedByEntry, realFolders, ...(resumeAfter ? { resumeAfter } : {}) }
  }
  const capturedMap = new Map<string, DeletedFolderCapturedSessionsEntry[]>()
  for (const entry of scopedEntries) {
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
  for (const session of sessions) {
    if (input.signal?.aborted || input.budgetExpired()) {
      return { matchedByEntry, realFolders }
    }
    if (
      !session.cwd ||
      !isSafeCleanupPath(session.cwd, wslMappedDrives) ||
      !isSafeCleanupPath(session.filePath, wslMappedDrives) ||
      normalizeExecutionHostId(session.executionHostId) !== LOCAL_EXECUTION_HOST_ID ||
      parseWslUncPath(session.filePath) ||
      (session.cwd ? parseWslUncPath(session.cwd) : false) ||
      !isAiVaultDeletableAgent(session.agent)
    ) {
      continue
    }
    const sid = resolvedCapturedSessionId(session)
    const candidates = sid ? capturedMap.get(`${session.agent}\0${sid}`) : undefined
    if (!candidates?.length) {
      continue
    }
    const modMs = Date.parse(session.modifiedAt)
    if (!Number.isFinite(modMs) || input.now - modMs < WORKSPACE_CLEANUP_RULE_GRACE_MS) {
      continue
    }
    for (const entry of candidates) {
      if (modMs > entry.removedAt) {
        continue
      }
      if (
        !(await isCwdInsideExistingFolder(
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
        ...(sid ? { sessionId: sid } : {}),
        modifiedAt: session.modifiedAt
      })
      matchedByEntry.set(entry.workspaceId, group)
      break
    }
  }
  return { matchedByEntry, realFolders, ...(resumeAfter ? { resumeAfter } : {}) }
}
