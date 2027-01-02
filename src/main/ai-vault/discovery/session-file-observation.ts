import { createHash } from 'node:crypto'
import type { AiVaultScanIssue } from '../../../shared/ai-vault/contracts/ai-vault-types'
import {
  wslGatedLstat,
  wslGatedStat
} from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import type {
  SessionSidecarObservation,
  SessionSidecarStat
} from '../parse-cache/session-sidecar-stat'
import { scanIssueTextFromError } from '../parsing/session-scan-issues'
import { throwIfAiVaultScanCancelled } from '../scan-lifecycle/ai-vault-scan-cancellation'
import type { SessionDiscoveredFile } from './session-discovery-stat-cache'
import { isMissingTranscriptPathError } from './session-path-absence'

export type SessionFileObservation =
  | SessionDiscoveredFile
  | { issue: Omit<AiVaultScanIssue, 'agent' | 'kind' | 'executionHostId'> }

export type SessionContentRevision = (
  path: string,
  signal?: AbortSignal
) => Promise<SessionSidecarStat | undefined>

export type DirectoryIdentity = {
  readonly dev: number
  readonly ino: number
  readonly mtimeMs: number
  readonly ctimeMs: number
  readonly mode: number
}

export async function directoryIdentity(
  path: string,
  followSymlinks: boolean,
  signal?: AbortSignal
): Promise<DirectoryIdentity | 'not-directory' | null> {
  try {
    const info = followSymlinks
      ? await wslGatedStat(path, 'scan', signal)
      : await wslGatedLstat(path, 'scan', signal)
    if (!info.isDirectory()) {
      return 'not-directory'
    }
    const { dev, ino, mtimeMs, ctimeMs, mode } = info
    return { dev, ino, mtimeMs, ctimeMs, mode }
  } catch {
    throwIfAiVaultScanCancelled(signal)
    return null
  }
}

export async function directoryMtime(path: string, signal?: AbortSignal): Promise<number | null> {
  try {
    return (await wslGatedStat(path, 'scan', signal)).mtimeMs
  } catch {
    throwIfAiVaultScanCancelled(signal)
    return null
  }
}

export async function observeSessionFile(
  path: string,
  contentDependencyPath?: (path: string) => string | undefined | Promise<string | undefined>,
  signal?: AbortSignal,
  contentRevision?: SessionContentRevision
): Promise<SessionFileObservation> {
  try {
    const fileStat = await wslGatedStat(path, 'scan', signal)
    const sidecarPath = contentDependencyPath ? await contentDependencyPath(path) : undefined
    const revision = contentRevision ? await contentRevision(path, signal) : undefined
    const sidecar = sidecarPath
      ? await observeSessionSidecar(sidecarPath, signal)
      : (revision ?? (contentRevision ? 'unknown' : 'none'))
    return {
      file: {
        path,
        mtimeMs: revision ? Math.max(fileStat.mtimeMs, revision.mtimeMs) : fileStat.mtimeMs,
        sizeBytes: fileStat.size,
        ...(revision?.revision === undefined
          ? {}
          : { revision: contentRevisionStamp(revision.revision) }),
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

/** A safe integer, since caches and the search index keep the stamp in a numeric column. */
function contentRevisionStamp(revision: string): number {
  return Number.parseInt(createHash('sha256').update(revision).digest('hex').slice(0, 13), 16)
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
