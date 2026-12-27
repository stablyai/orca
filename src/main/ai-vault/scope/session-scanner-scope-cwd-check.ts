import { yieldToEventLoop } from '../../../shared/concurrency/event-loop-yield'
import { isOrcaJournalSessionPath } from '../../../shared/ai-vault/session-display/orca-journal-session-path'
import type { createAiVaultScopeCwdMatcher } from '../../../shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import {
  lookupSessionScopeCwds,
  resolveSessionScopeCwd,
  storeSessionScopeCwd,
  type SessionScopeCwdStamp
} from '../parse-cache/session-parse-cache-store'
import { sidecarUnchanged } from '../parse-cache/session-sidecar-stat'
import { throwIfAiVaultScanCancelled } from '../scan-lifecycle/ai-vault-scan-cancellation'
import {
  fileVersionStamp,
  type FileWithMtime,
  type SessionFileCandidate
} from '../session-scanner-types'
import { AI_VAULT_SCOPE_CWD_SOURCES, matchesScopeCwd } from './session-scope-cwd'

// Yield between database lookup batches to keep scanner requests responsive.
export const SCOPE_LOOKUP_BATCH = 500

export async function lookupScopeCwds(
  candidates: readonly SessionFileCandidate[],
  signal: AbortSignal | undefined
): Promise<void> {
  // The Antigravity fold has no cwd until the per-scan history join runs.
  const paths = candidates
    .filter((candidate) => !candidate.antigravityHistoryPath)
    .map((candidate) => candidate.file.path)
  for (let start = 0; start < paths.length; start += SCOPE_LOOKUP_BATCH) {
    throwIfAiVaultScanCancelled(signal)
    lookupSessionScopeCwds(paths.slice(start, start + SCOPE_LOOKUP_BATCH))
    await yieldToEventLoop()
  }
}

/** Skip known absent or out-of-scope cwds; cache readable versions to avoid repeated header reads. */
export async function mayBeInScope(
  candidate: SessionFileCandidate,
  inScope: ReturnType<typeof createAiVaultScopeCwdMatcher>,
  platform: NodeJS.Platform,
  signal: AbortSignal | undefined
): Promise<boolean> {
  const { file } = candidate
  if (candidate.antigravityHistoryPath) {
    return true
  }
  const resolve = () =>
    resolveSessionScopeCwd(file.path, (stamp) => stampMatchesFile(stamp, file, platform))
  let known = resolve()
  const source = AI_VAULT_SCOPE_CWD_SOURCES[candidate.agent]
  if (known === 'read' && source.kind === 'read' && !isOrcaJournalSessionPath(file.path)) {
    const read = await source.readCwd(candidate, signal)
    throwIfAiVaultScanCancelled(signal)
    if (read !== null) {
      storeSessionScopeCwd(file.path, {
        mtimeMs: file.mtimeMs,
        sizeBytes: fileVersionStamp(file) ?? null,
        platform,
        cwd: read.cwd,
        ...(file.sidecar === undefined ? {} : { sidecar: file.sidecar })
      })
    }
    known = resolve()
  }
  return typeof known === 'string' || matchesScopeCwd(candidate, known.cwd, inScope, signal)
}

function stampMatchesFile(
  stamp: SessionScopeCwdStamp,
  file: FileWithMtime,
  platform: NodeJS.Platform
): boolean {
  const fileStamp = fileVersionStamp(file)
  return (
    stamp.platform === platform &&
    stamp.mtimeMs === file.mtimeMs &&
    (stamp.sizeBytes === null || fileStamp === undefined || stamp.sizeBytes === fileStamp) &&
    sidecarUnchanged(stamp.sidecar, file.sidecar)
  )
}
