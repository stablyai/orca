import { lstat, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import type { AiVaultPrepareSessionResumeArgs } from '../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import { prepareAntigravitySlotResumeForTerminal } from '../../antigravity/antigravity-session-slot-lookup'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { getAiVaultWslHomeDirs } from '../discovery/ai-vault-scan-roots'
import { invalidateAiVaultSessionListCache } from '../listing/cached-session-list'
import { deleteAiVaultSessionFile, type AiVaultSessionPathRemover } from './session-delete'
import { invalidateSessionParseCacheEntry } from '../parse-cache/session-parse-cache-store'
import { invalidateAiVaultBackgroundCache } from '../scan-service/session-scanner-background'
import {
  antigravitySiblingTranscriptPath,
  isAntigravitySessionSlotTranscriptPath
} from '../scanners/antigravity/session-scanner-antigravity-paths'
import type { AiVaultAgent } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type {
  AiVaultDeleteSessionArgs,
  AiVaultDeleteSessionResult
} from '../../../shared/ai-vault/contracts/ai-vault-session-deletion'
import { isAiVaultDatabaseRowAgent } from '../../../shared/ai-vault/contracts/ai-vault-session-deletion'
import { buildOpenCodeSqliteCandidatePath } from '../../../shared/agent-session/lifecycle/provider-handles/opencode-sqlite-session-path'
import { deleteHostCodexSession } from './codex-session-delete'
import { deleteHostOpenCodeSession, resolveOpenCodeSessionRow } from './opencode-session-delete'
import {
  getRemoteAiVaultSessionDeleteDeps,
  removeAiVaultSessionPathPermanently,
  type HostAiVaultSessionDeleteDeps
} from './ai-vault-remote-delete-registry'

export {
  configureRemoteAiVaultSessionDelete,
  removeAiVaultSessionPathPermanently,
  type HostAiVaultSessionDeleteDeps
} from './ai-vault-remote-delete-registry'

/** A paired client's delete: never trust its host stamp, only this host's own files. */
export async function deleteAiVaultSessionForRemoteClient(
  args: Omit<AiVaultDeleteSessionArgs, 'executionHostId'>
): Promise<AiVaultDeleteSessionResult> {
  return deleteHostAiVaultSession(
    { ...args, executionHostId: LOCAL_EXECUTION_HOST_ID },
    getRemoteAiVaultSessionDeleteDeps()
  )
}

/** Validate against this host's roots, delete, then invalidate caches so the row cannot resurrect. */
export async function deleteHostAiVaultSession(
  args: AiVaultDeleteSessionArgs | undefined,
  deps: HostAiVaultSessionDeleteDeps
): Promise<AiVaultDeleteSessionResult> {
  // Default absent payload fields because the validator destructures its input.
  const wslHomeDirs = await getAiVaultWslHomeDirs()
  const agent = args?.agent as AiVaultAgent
  const filePath = args?.filePath ?? ''
  let changed = true
  const onAlreadyAbsent = (): void => {
    changed = false
  }
  const result =
    agent === 'codex'
      ? await deleteHostCodexSession(
          {
            filePath,
            sessionId: args?.sessionId,
            executionHostId: args?.executionHostId,
            wslHomeDirs
          },
          onAlreadyAbsent
        )
      : isAiVaultDatabaseRowAgent(agent)
        ? await deleteHostOpenCodeSession(
            {
              agent,
              filePath,
              sessionId: args?.sessionId,
              executionHostId: args?.executionHostId,
              wslHomeDirs
            },
            onAlreadyAbsent
          )
        : await deleteAiVaultSessionFile(
            {
              agent,
              sessionId: args?.sessionId,
              filePath,
              executionHostId: args?.executionHostId,
              wslHomeDirs
            },
            deps.removePath,
            onAlreadyAbsent
          )

  if (result.outcome === 'deleted') {
    await invalidateDeletedAiVaultSessionPaths(
      deletedCachePaths(agent, filePath, args?.sessionId),
      deps,
      changed
    )
  }

  return result
}

/** Bytes a removal frees; symlinks count as themselves, never their targets. */
async function measurePathBytes(path: string): Promise<number> {
  const stats = await lstat(path).catch(() => null)
  if (!stats?.isDirectory()) {
    return stats?.size ?? 0
  }
  const entries = await readdir(path).catch(() => [])
  let total = 0
  for (const entry of entries) {
    total += await measurePathBytes(join(path, entry))
  }
  return total
}

/** Cleanup deletes for good: the Trash would keep the space it is meant to free. Caches clear once. */
export async function deleteHostAiVaultSessionsPermanently(
  targets: readonly { agent: AiVaultAgent; filePath: string }[],
  /** Asked right before each removal; false keeps that session (neither deleted nor failed). */
  shouldDelete: (target: {
    agent: AiVaultAgent
    filePath: string
  }) => Promise<boolean> = async () => true,
  signal?: AbortSignal
): Promise<{ deleted: number; failed: number; freedBytes: number; alreadyAbsent?: number }> {
  const wslHomeDirs = await getAiVaultWslHomeDirs()
  const deletedPaths: string[] = []
  let absent = 0
  let deleted = 0
  let failed = 0
  let freedBytes = 0
  // Measured per validated removal, so companion folders count and a refused removal doesn't.
  const removeAndMeasure: AiVaultSessionPathRemover = async (removal) => {
    signal?.throwIfAborted()
    const sizeBytes = await measurePathBytes(removal.path)
    signal?.throwIfAborted()
    await removeAiVaultSessionPathPermanently(removal)
    freedBytes += sizeBytes
  }
  try {
    for (const target of targets) {
      if (signal?.aborted) {
        break
      }
      let alreadyAbsent = false
      const result = await deleteAiVaultSessionFile(
        { ...target, executionHostId: LOCAL_EXECUTION_HOST_ID, wslHomeDirs },
        removeAndMeasure,
        () => {
          alreadyAbsent = true
        },
        async () => !signal?.aborted && (await shouldDelete(target)) && !signal?.aborted
      )
      if (result === null) {
        continue
      }
      if (result.outcome === 'deleted') {
        // Cleanup reports drive a second refresh path. Count only actual transcript removals.
        if (alreadyAbsent) {
          absent += 1
        } else {
          deleted += 1
        }
        deletedPaths.push(...deletedCachePaths(target.agent, target.filePath))
      } else {
        failed += 1
      }
    }
  } finally {
    await invalidateDeletedAiVaultSessionPaths(
      deletedPaths,
      getRemoteAiVaultSessionDeleteDeps(),
      deleted > 0
    )
  }
  return { deleted, failed, freedBytes, ...(absent ? { alreadyAbsent: absent } : {}) }
}

function deletedCachePaths(
  agent: AiVaultAgent | undefined,
  filePath: string,
  sessionId?: string
): string[] {
  if (agent && isAiVaultDatabaseRowAgent(agent)) {
    const row = resolveOpenCodeSessionRow(filePath, sessionId)
    const candidatePath = row ? buildOpenCodeSqliteCandidatePath(row.dbPath, row.sessionId) : null
    return candidatePath && candidatePath !== filePath ? [filePath, candidatePath] : [filePath]
  }
  const sibling = agent === 'antigravity' ? antigravitySiblingTranscriptPath(filePath) : null
  return sibling ? [filePath, sibling] : [filePath]
}

/** Notify all windows once per deletion batch, including partial progress before cancellation. */
export async function invalidateDeletedAiVaultSessionPaths(
  deletedPaths: readonly string[],
  deps: HostAiVaultSessionDeleteDeps = getRemoteAiVaultSessionDeleteDeps(),
  changed = true
): Promise<void> {
  if (deletedPaths.length === 0) {
    return
  }
  await invalidateHostSessionCaches(deletedPaths, deps)
  try {
    if (changed) {
      deps.onLocalSessionDeleted?.()
    } else {
      deps.onLocalSessionDeleted?.('already-absent')
    }
  } catch (error) {
    console.warn('[ai-vault] could not notify desktop of session deletion', error)
  }
}

async function invalidateHostSessionCaches(
  paths: readonly string[],
  deps: HostAiVaultSessionDeleteDeps
): Promise<void> {
  deps.invalidateMultiHostListCache?.()
  invalidateAiVaultSessionListCache()
  // Use the scanner's raw keys; path normalization could miss a parse-cache entry.
  for (const path of paths) {
    invalidateSessionParseCacheEntry(path)
  }
  await (deps.invalidateBackgroundCache ?? invalidateAiVaultBackgroundCache)([...paths]).catch(
    (error) => {
      console.warn('[ai-vault] background cache invalidation failed:', error)
    }
  )
}

export async function prepareAntigravitySlotTerminalResume(
  args: Pick<AiVaultPrepareSessionResumeArgs, 'agent' | 'fork' | 'filePath' | 'sessionId'>,
  fallbackDataDirectory?: string
): Promise<void> {
  const dataDirectory = hasAppEnvironment() ? getProfileUserDataPath() : fallbackDataDirectory
  const { agent, fork, filePath, sessionId } = args
  if (agent !== 'antigravity' || fork || isWslUncPath(filePath) || !dataDirectory) {
    return
  }
  if (await prepareAntigravitySlotResumeForTerminal({ dataDirectory, filePath, sessionId })) {
    await invalidateDeletedAiVaultSessionPaths(deletedCachePaths('antigravity', filePath))
  }
}

export async function ensureAntigravitySlotDeleteOwnership(
  args: { agent?: AiVaultAgent; filePath?: unknown } | undefined,
  ensureHost?: () => Promise<void>
): Promise<AiVaultDeleteSessionResult | null> {
  const path = typeof args?.filePath === 'string' ? args.filePath.trim() : ''
  if (args?.agent !== 'antigravity' || !ensureHost || !path) {
    return null
  }
  if (!isAntigravitySessionSlotTranscriptPath(resolve(path))) {
    return null
  }
  try {
    await ensureHost()
    return null
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e)
    return { outcome: 'failed', agent: args.agent, error }
  }
}
