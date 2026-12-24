import type { AiVaultScanIssue } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { wslGatedStat } from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import type { SessionSidecarObservation } from '../parse-cache/session-sidecar-stat'
import { scanIssueTextFromError } from '../parsing/session-scan-issues'
import { throwIfAiVaultScanCancelled } from '../scan-lifecycle/ai-vault-scan-cancellation'
import type { SessionDiscoveredFile } from './session-discovery-stat-cache'
import { isMissingTranscriptPathError } from './session-path-absence'

export type SessionFileObservation =
  | SessionDiscoveredFile
  | { issue: Omit<AiVaultScanIssue, 'agent' | 'kind' | 'executionHostId'> }

export async function directoryMtime(path: string, signal?: AbortSignal): Promise<number | null> {
  try {
    return (await wslGatedStat(path, 'scan', signal)).mtimeMs
  } catch {
    throwIfAiVaultScanCancelled(signal)
    return null
  }
}

export type ContentDependencyResolver = (
  path: string
) => string | readonly string[] | undefined | Promise<string | readonly string[] | undefined>

async function observeSessionSidecars(
  paths: readonly string[],
  signal?: AbortSignal
): Promise<{ sidecar: SessionSidecarObservation; sidecarPath: string | undefined }> {
  if (paths.length === 0) {
    return { sidecar: 'none', sidecarPath: undefined }
  }
  const observations = await Promise.all(
    paths.map(async (entryPath) => ({
      entryPath,
      obs: await observeSessionSidecar(entryPath, signal)
    }))
  )
  const unknown = observations.find((item) => item.obs === 'unknown')
  if (unknown) {
    return { sidecar: 'unknown', sidecarPath: unknown.entryPath }
  }
  const parts: string[] = []
  let maxMtimeMs = 0
  let totalSizeBytes = 0
  for (let index = 0; index < observations.length; index += 1) {
    const obs = observations[index]?.obs
    if (obs && typeof obs === 'object') {
      parts.push(`${index}:${obs.mtimeMs}:${obs.sizeBytes}`)
      if (obs.mtimeMs > maxMtimeMs) {
        maxMtimeMs = obs.mtimeMs
      }
      totalSizeBytes += obs.sizeBytes
    }
  }
  if (parts.length === 0) {
    return { sidecar: 'none', sidecarPath: paths[0] }
  }
  return {
    sidecar: {
      path: `multi:${parts.join('|')}`,
      mtimeMs: maxMtimeMs,
      sizeBytes: totalSizeBytes
    },
    sidecarPath: paths[0]
  }
}

export async function observeSessionFile(
  path: string,
  contentDependencyPath?: ContentDependencyResolver,
  signal?: AbortSignal
): Promise<SessionFileObservation> {
  try {
    const fileStat = await wslGatedStat(path, 'scan', signal)
    const resolved = contentDependencyPath ? await contentDependencyPath(path) : undefined
    const { sidecar, sidecarPath } =
      typeof resolved === 'string'
        ? { sidecar: await observeSessionSidecar(resolved, signal), sidecarPath: resolved }
        : resolved
          ? await observeSessionSidecars(resolved, signal)
          : { sidecar: 'none' as const, sidecarPath: undefined }
    return {
      file: {
        path,
        mtimeMs: fileStat.mtimeMs,
        sizeBytes: fileStat.size,
        sidecar,
        dev: fileStat.dev,
        ino: fileStat.ino,
        nlink: fileStat.nlink
      },
      sidecarPath
    }
  } catch (err) {
    return { issue: { path, ...scanIssueTextFromError(err) } }
  }
}

/** Only missing sidecars are none; other stat failures stay unknown so cached enrichment can retry. */
export async function observeSessionSidecar(
  filePath: string | undefined,
  signal?: AbortSignal
): Promise<SessionSidecarObservation> {
  if (!filePath) {
    return 'none'
  }
  try {
    const fileStat = await wslGatedStat(filePath, 'scan', signal)
    return {
      path: filePath,
      mtimeMs: fileStat.mtimeMs,
      sizeBytes: fileStat.size
    }
  } catch (error) {
    return isMissingTranscriptPathError(error) ? 'none' : 'unknown'
  }
}
