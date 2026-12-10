import { dirname, join } from 'node:path'
import type { WslMappedDriveAnswer } from '../../wsl/filesystem/wsl-mapped-drive-last-known'
import { areSafeCleanupPaths } from '../../workspaces/cleanup/chat-history/folder-presence'
import type { AiVaultDeletableAgent } from '../../../shared/ai-vault/contracts/ai-vault-session-deletion'
import { isAiVaultDatabaseRowAgent } from '../../../shared/ai-vault/contracts/ai-vault-session-deletion'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { buildOpenCodeSqliteCandidatePath } from '../../../shared/agent-session/lifecycle/provider-handles/opencode-sqlite-session-path'
import { WORKSPACE_CLEANUP_RULE_GRACE_MS } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { isInGoneFolder } from '../../workspaces/cleanup/chat-history/gone-folder-identity'
import { parseAgentSessionFile } from '../parsing/session-scanner-agent-parser'
import {
  createAntigravityWorkspaceResolver,
  readLocalAntigravityHistory,
  type AntigravityWorkspaceResolver
} from '../scanners/antigravity/session-scanner-antigravity-history'
import {
  antigravityConversationDirFromTranscriptPath,
  isAntigravityChunkTranscriptPath
} from '../scanners/antigravity/session-scanner-antigravity-paths'
import { withCursorChatMetaScan } from '../scanners/cursor/session-scanner-cursor-chat-meta'
import { invalidateSessionParseCacheEntry } from '../parse-cache/session-parse-cache-store'
import type { AiVaultScanOptions } from '../session-scanner-types'
import { removeAiVaultSessionPathPermanently } from './ai-vault-remote-delete-registry'
import { deleteAiVaultSessionFile } from './session-delete'
import {
  validateAiVaultSessionDeleteTarget,
  type ValidateAiVaultSessionDeleteTargetArgs
} from './session-delete-target'
import {
  deletedAiVaultCachePaths,
  measureAiVaultRemovalBytes,
  resolveCursorChatMetaRemovals,
  resolveCursorSessionCwd,
  resolveOpenCodeSessionRow,
  snapshotRemovals,
  snapsEqual,
  statFileBigInt
} from './session-delete-unchanged-snapshot'

export type DeleteSessionIfUnchangedAgent = Exclude<AiVaultDeletableAgent, 'claude' | 'codex'>
export type DeleteSessionIfUnchangedTarget = {
  agent: DeleteSessionIfUnchangedAgent
  filePath: string
  sessionId: string
  listedModifiedAt: string
  folderKey: string
  cwd: string | null
  removedAt?: number
}
export type DeleteSessionsIfUnchangedRequest = {
  targets: DeleteSessionIfUnchangedTarget[]
  wslMappedDrives?: WslMappedDriveAnswer[]
  now: number
  rootOptions?: Omit<AiVaultScanOptions, 'signal'>
}
type KeptReason = 'idleGrace' | 'resumedElsewhere' | 'changedMidCheck' | 'unreadable'
export type VerifiedOpenCodeDeleteTarget = {
  agent: 'opencode2'
  filePath: string
  sessionId: string
}
export type DeleteSessionsIfUnchangedResult = {
  deleted: number
  failed: number
  freedBytes: number
  kept: Record<KeptReason, number>
  deletedPaths: string[]
  /** OpenCode rows rechecked off-main; deleted asynchronously via CLI in the main host. */
  verifiedOpenCodeTargets?: VerifiedOpenCodeDeleteTarget[]
}

const mtimeMs = (ns: bigint): number => Number(ns / 1_000_000n)
const isIdleBeforeRemoved = (ms: number, now: number, removedAt?: number): boolean =>
  now - ms >= WORKSPACE_CLEANUP_RULE_GRACE_MS && (removedAt === undefined || ms <= removedAt)
const timeGuardFailure = (
  ms: number,
  target: DeleteSessionIfUnchangedTarget,
  now: number
): KeptReason | null => {
  const listedMs = Date.parse(target.listedModifiedAt)
  return Number.isFinite(listedMs) && Math.abs(ms - listedMs) > 1
    ? 'changedMidCheck'
    : isIdleBeforeRemoved(ms, now, target.removedAt)
      ? null
      : 'idleGrace'
}

type TargetOutcome =
  | { outcome: 'deleted'; bytes: number }
  | { outcome: 'verifiedOpenCode'; target: VerifiedOpenCodeDeleteTarget }
  | { outcome: 'failed' }
  | { outcome: 'kept'; reason: KeptReason }

async function deleteOpenCodeIfUnchanged(
  target: DeleteSessionIfUnchangedTarget,
  request: DeleteSessionsIfUnchangedRequest,
  signal?: AbortSignal
): Promise<TargetOutcome> {
  const row = resolveOpenCodeSessionRow(target.filePath, target.sessionId)
  if (!row) {
    return { outcome: 'kept', reason: 'unreadable' }
  }
  const parsed = await parseAgentSessionFile(
    {
      agent: 'opencode2',
      codexHome: null,
      file: {
        path: buildOpenCodeSqliteCandidatePath(row.dbPath, row.sessionId),
        mtimeMs: 0,
        modifiedAt: target.listedModifiedAt
      }
    },
    process.platform,
    undefined,
    signal
  ).catch(() => null)
  const parsedMs = parsed ? Date.parse(parsed.modifiedAt) : Number.NaN
  if (!parsed?.cwd || !Number.isFinite(parsedMs)) {
    return { outcome: 'kept', reason: 'unreadable' }
  }
  const timeIssue = timeGuardFailure(parsedMs, target, request.now)
  if (timeIssue) {
    return { outcome: 'kept', reason: timeIssue }
  }
  if (!(await isInGoneFolder(parsed.cwd, target.folderKey, request.wslMappedDrives))) {
    return { outcome: 'kept', reason: 'resumedElsewhere' }
  }
  signal?.throwIfAborted()
  return {
    outcome: 'verifiedOpenCode',
    target: { agent: 'opencode2', filePath: target.filePath, sessionId: row.sessionId }
  }
}

async function deleteFileTargetIfUnchanged(
  target: DeleteSessionIfUnchangedTarget,
  request: DeleteSessionsIfUnchangedRequest,
  getAgyResolver: () => AntigravityWorkspaceResolver,
  signal?: AbortSignal
): Promise<TargetOutcome> {
  const mainBefore = await statFileBigInt(target.filePath)
  if (mainBefore === null || mainBefore === 'missing') {
    return { outcome: 'kept', reason: 'unreadable' }
  }
  const mainMs = mtimeMs(mainBefore.mtimeNs)
  const chunkedAgy =
    target.agent === 'antigravity' && isAntigravityChunkTranscriptPath(target.filePath)
  if (!chunkedAgy) {
    const timeIssue = timeGuardFailure(mainMs, target, request.now)
    if (timeIssue) {
      return { outcome: 'kept', reason: timeIssue }
    }
  }
  const deleteArgs: ValidateAiVaultSessionDeleteTargetArgs = {
    agent: target.agent,
    sessionId: target.sessionId,
    filePath: target.filePath,
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    wslHomeDirs: [],
    rootOptions: request.rootOptions
  }
  const validation = validateAiVaultSessionDeleteTarget(deleteArgs)
  if (!validation.allowed) {
    return { outcome: 'failed' }
  }
  const extraRemovals =
    target.agent === 'cursor'
      ? await resolveCursorChatMetaRemovals(target.filePath, validation.removals)
      : []
  const removals = [...extraRemovals, ...validation.removals]
  const beforeSnap = await snapshotRemovals(removals, signal)
  if (!beforeSnap) {
    return { outcome: 'kept', reason: 'unreadable' }
  }
  if (chunkedAgy) {
    const chunkDir = dirname(target.filePath)
    let maxChunkMs = mainMs
    for (const [p, s] of beforeSnap) {
      if (dirname(p) === chunkDir) {
        maxChunkMs = Math.max(maxChunkMs, mtimeMs(s.mtimeNs))
      }
    }
    const timeIssue = timeGuardFailure(maxChunkMs, target, request.now)
    if (timeIssue) {
      return { outcome: 'kept', reason: timeIssue }
    }
  }
  if (
    ![...beforeSnap.values()].every((s) =>
      isIdleBeforeRemoved(mtimeMs(s.mtimeNs), request.now, target.removedAt)
    )
  ) {
    return { outcome: 'kept', reason: 'idleGrace' }
  }
  const parsed = await parseAgentSessionFile(
    {
      agent: target.agent,
      codexHome: null,
      file: { path: target.filePath, mtimeMs: mainMs, modifiedAt: new Date(mainMs).toISOString() }
    },
    process.platform,
    undefined,
    signal
  ).catch(() => null)
  let cwd = parsed?.cwd ?? null
  if (target.agent === 'antigravity' && parsed && cwd === null) {
    const convDir = antigravityConversationDirFromTranscriptPath(target.filePath)
    const agyHome = convDir ? dirname(dirname(convDir)) : null
    if (agyHome) {
      cwd = (
        await getAgyResolver()
          .enrich(parsed, join(agyHome, 'history.jsonl'))
          .catch(() => parsed)
      ).cwd
    }
  } else if (target.agent === 'cursor' && cwd === null) {
    cwd = await resolveCursorSessionCwd(target.filePath, signal)
  }
  if (!cwd || !(await isInGoneFolder(cwd, target.folderKey, request.wslMappedDrives))) {
    return { outcome: 'kept', reason: cwd ? 'resumedElsewhere' : 'unreadable' }
  }
  const [mainAfter, afterSnap] = await Promise.all([
    statFileBigInt(target.filePath),
    snapshotRemovals(removals, signal)
  ])
  if (
    mainAfter === null ||
    mainAfter === 'missing' ||
    mainAfter.size !== mainBefore.size ||
    mainAfter.mtimeNs !== mainBefore.mtimeNs ||
    !afterSnap ||
    !snapsEqual(beforeSnap, afterSnap)
  ) {
    return { outcome: 'kept', reason: 'changedMidCheck' }
  }
  let bytes = 0
  const remove = async (removal: (typeof removals)[number]): Promise<void> => {
    signal?.throwIfAborted()
    const sizeBytes = await measureAiVaultRemovalBytes(removal.path, signal)
    signal?.throwIfAborted()
    await removeAiVaultSessionPathPermanently(removal)
    bytes += sizeBytes
  }
  const res = await deleteAiVaultSessionFile(deleteArgs, remove, extraRemovals)
  return res.outcome === 'deleted' ? { outcome: 'deleted', bytes } : { outcome: 'failed' }
}

/** Rechecks non-Claude/Codex sessions off Electron main and permanently deletes unchanged ones. */
export async function deleteAiVaultSessionsIfUnchanged(
  request: DeleteSessionsIfUnchangedRequest,
  signal?: AbortSignal
): Promise<DeleteSessionsIfUnchangedResult> {
  const kept: Record<KeptReason, number> = {
    idleGrace: 0,
    resumedElsewhere: 0,
    changedMidCheck: 0,
    unreadable: 0
  }
  const deletedPaths: string[] = []
  const verifiedOpenCodeTargets: VerifiedOpenCodeDeleteTarget[] = []
  let [deleted, failed, freedBytes] = [0, 0, 0]
  let agyResolver: AntigravityWorkspaceResolver | null = null
  const getAgyResolver = (): AntigravityWorkspaceResolver =>
    (agyResolver ??= createAntigravityWorkspaceResolver((h, onErr) =>
      readLocalAntigravityHistory(h, signal, onErr)
    ))

  const run = async (): Promise<DeleteSessionsIfUnchangedResult> => {
    for (const target of request.targets) {
      if (signal?.aborted) {
        break
      }
      if (!areSafeCleanupPaths([target.cwd, target.filePath], request.wslMappedDrives)) {
        kept.unreadable += 1
        continue
      }
      const result = isAiVaultDatabaseRowAgent(target.agent)
        ? await deleteOpenCodeIfUnchanged(target, request, signal)
        : await deleteFileTargetIfUnchanged(target, request, getAgyResolver, signal)
      if (result.outcome === 'deleted') {
        deleted += 1
        freedBytes += result.bytes
        for (const p of deletedAiVaultCachePaths(target.agent, target.filePath, target.sessionId)) {
          invalidateSessionParseCacheEntry(p)
          deletedPaths.push(p)
        }
      } else if (result.outcome === 'verifiedOpenCode') {
        verifiedOpenCodeTargets.push(result.target)
      } else if (result.outcome === 'failed') {
        failed += 1
      } else {
        kept[result.reason] += 1
      }
    }
    return {
      deleted,
      failed,
      freedBytes,
      kept,
      deletedPaths,
      ...(verifiedOpenCodeTargets.length > 0 ? { verifiedOpenCodeTargets } : {})
    }
  }
  return request.targets.some((t) => t.agent === 'cursor')
    ? withCursorChatMetaScan(request.rootOptions ?? {}, run)
    : run()
}
