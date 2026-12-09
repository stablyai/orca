import { readTemporaryRecoveryArchiveStatus } from '../../native-chat/conversation-files/native-chat-temporary-archive-policy-status'
import { readTemporaryCheckoutHolds } from '../../native-chat/conversation-files/native-chat-temporary-archive-status'
import type { WorkspaceCleanupTerminalRuntime } from './workspace-cleanup-terminal-activity'
import {
  inspectChatTemporaryStorage,
  inspectChatTemporaryParks,
  sweepChatTemporaryStorage
} from '../../native-chat/conversation-files/native-chat-temporary-storage'
import type {
  WorkspaceCleanupTemporaryPreview,
  WorkspaceCleanupTemporaryJob
} from '../../../shared/workspace-cleanup/workspace-cleanup-profile-storage'
import { createWorkspaceCleanupTemporaryOptions } from './workspace-cleanup-temporary-session-gate'
export { createWorkspaceCleanupTemporarySessionGate } from './workspace-cleanup-temporary-session-gate'

export async function previewWorkspaceCleanupTemporaryStorage(
  runtime: WorkspaceCleanupTerminalRuntime,
  directory: string,
  generated: boolean,
  signal?: AbortSignal,
  includeLegacyScratch = false,
  expireGitSandboxes = false
): Promise<WorkspaceCleanupTemporaryPreview> {
  let incomplete = false
  const blocked = { active: new Set<string>(), unknown: new Set<string>() }
  const options = createWorkspaceCleanupTemporaryOptions(
    runtime,
    directory,
    generated,
    () => {
      incomplete = true
    },
    signal,
    blocked
  )
  options.expireGitSandboxes = expireGitSandboxes
  const scopes = [options]
  if (includeLegacyScratch) {
    scopes.push(
      createWorkspaceCleanupTemporaryOptions(
        runtime,
        directory,
        true,
        () => {
          incomplete = true
        },
        signal,
        blocked,
        'scratch-generated'
      )
    )
  }
  const retainedParks = (
    await Promise.all(scopes.map((scope) => inspectChatTemporaryParks(directory, scope)))
  ).flat()
  if (retainedParks.length) {
    incomplete = true
  }
  const candidates: WorkspaceCleanupTemporaryPreview['candidates'] = []
  let kept = 0
  for (const scope of scopes) {
    const sessionChecks = new Map<string, Promise<boolean | null | undefined>>()
    const rows = await inspectChatTemporaryStorage(directory, scope)
    const deadline = performance.now() + 30_000
    for (const row of rows) {
      signal?.throwIfAborted()
      if (performance.now() >= deadline) {
        incomplete = true
        break
      }
      if (row.sessionKey && !sessionChecks.has(row.sessionKey)) {
        sessionChecks.set(row.sessionKey, Promise.resolve(scope.canRemoveSession?.(row.sessionKey)))
      }
      if (
        (row.reason === 'idle' ||
          row.reason === 'chat-removed' ||
          row.reason === 'generated-output') &&
        row.sessionKey &&
        (await sessionChecks.get(row.sessionKey)) === true
      ) {
        candidates.push({ path: row.path, reason: row.reason })
      } else {
        kept++
      }
    }
  }
  return {
    evaluatedAt: Date.now(),
    candidates,
    kept,
    incomplete,
    retainedParks,
    retainedCheckouts: await readTemporaryCheckoutHolds(directory),
    recoveryArchive: await readTemporaryRecoveryArchiveStatus(directory),
    blocked: {
      activeSessions: blocked.active.size,
      unverifiedSessions: blocked.unknown.size,
      retainedParks: retainedParks.length
    }
  }
}

export async function reclaimWorkspaceCleanupTemporaryStorage(
  runtime: WorkspaceCleanupTerminalRuntime,
  directory: string,
  generated: boolean,
  includeLegacyScratch = false,
  expireGitSandboxes = false
): Promise<NonNullable<WorkspaceCleanupTemporaryJob['result']>> {
  let incomplete = false
  const blocked = { active: new Set<string>(), unknown: new Set<string>() }
  const options = createWorkspaceCleanupTemporaryOptions(
    runtime,
    directory,
    generated,
    () => {
      incomplete = true
    },
    undefined,
    blocked
  )
  options.expireGitSandboxes = expireGitSandboxes
  const scopes = [options]
  if (includeLegacyScratch) {
    scopes.push(
      createWorkspaceCleanupTemporaryOptions(
        runtime,
        directory,
        true,
        () => {
          incomplete = true
        },
        undefined,
        blocked,
        'scratch-generated'
      )
    )
  }
  const result = { removed: 0, failed: 0 }
  const retainedParks: NonNullable<WorkspaceCleanupTemporaryPreview['retainedParks']> = []
  for (const scope of scopes) {
    await inspectChatTemporaryParks(directory, scope, true)
    const swept = await sweepChatTemporaryStorage(directory, scope)
    result.removed += swept.removed
    result.failed += swept.failed
    retainedParks.push(...(await inspectChatTemporaryParks(directory, scope, true)))
  }
  if (retainedParks.length) {
    incomplete = true
  }
  return {
    ...result,
    incomplete,
    retainedParks,
    retainedCheckouts: await readTemporaryCheckoutHolds(directory),
    recoveryArchive: await readTemporaryRecoveryArchiveStatus(directory),
    blocked: {
      activeSessions: blocked.active.size,
      unverifiedSessions: blocked.unknown.size,
      retainedParks: retainedParks.length
    }
  }
}
