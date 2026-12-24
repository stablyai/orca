import type { IPtyProvider } from '../../providers/pty/provider-contract'
import type { DaemonSessionOwnerResolution } from '../providers/routing/daemon-session-owner-resolution'
import type {
  PtyFencedTerminationRequest,
  PtyFencedTerminationOutcome
} from '../../../shared/terminal/pty/lifecycle/pty-fenced-termination'
import type { TerminalHost } from '../terminal-host/terminal-host'
import {
  beginTerminalHostFencedTermination,
  checkTerminalHostFencedTermination
} from '../terminal-host/terminal-host-fenced-termination'
import type { DaemonPtySpawnPreparations } from './daemon-pty-spawn-preparations'
import type { DaemonSessionAttachments } from './daemon-session-attachments'

type FencedOwner<T extends IPtyProvider> = DaemonSessionOwnerResolution<T> | { kind: 'replaced' }

export async function terminateResolvedDaemonSession(
  request: PtyFencedTerminationRequest,
  resolve: () => Promise<FencedOwner<IPtyProvider>>
): Promise<PtyFencedTerminationOutcome> {
  const resolution = await resolve()
  if (resolution.kind === 'absent') {
    return { outcome: 'already_exited' }
  }
  if (resolution.kind === 'replaced') {
    return { outcome: 'refused', reason: 'replaced' }
  }
  if (resolution.kind !== 'owner') {
    return { outcome: 'refused', reason: 'unverifiable', cause: 'not_confirmed' }
  }
  if (!resolution.provider.supportsFencedTermination?.(request.id, request.requireIdle)) {
    return { outcome: 'refused', reason: 'unsupported' }
  }
  return resolution.provider.killFenced?.(request) ?? { outcome: 'refused', reason: 'unsupported' }
}

export async function handleDaemonFencedTermination(
  payload: {
    sessionId: string
    expectedIncarnationId?: string
    requireNoAgentOwner?: boolean
    requireUnattached?: boolean
    requireIdle?: true
    idleCheckSinceMs?: number
  },
  deps: {
    host: TerminalHost
    preparations: Pick<DaemonPtySpawnPreparations, 'cancel'>
    attachments: Pick<DaemonSessionAttachments, 'clearInput'>
  }
): Promise<PtyFencedTerminationOutcome> {
  if (!payload.expectedIncarnationId) {
    return { outcome: 'refused', reason: 'unsupported' }
  }
  const fences = {
    id: payload.sessionId,
    expectedIncarnationId: payload.expectedIncarnationId,
    requireNoAgentOwner: payload.requireIdle === true || payload.requireNoAgentOwner === true,
    requireUnattached: payload.requireUnattached === true
  }
  const idleGuardStartedAt = payload.requireIdle ? Date.now() : undefined
  let idleShellPids: ReadonlySet<number> | undefined
  if (idleGuardStartedAt !== undefined) {
    // An owner or viewer refuses on its own; inspecting first would report its work instead.
    const checked = checkTerminalHostFencedTermination(fences, deps.host.fencedTerminationState)
    if ('refusal' in checked) {
      return checked.refusal
    }
    try {
      const boundary = Number.isSafeInteger(payload.idleCheckSinceMs)
        ? payload.idleCheckSinceMs!
        : idleGuardStartedAt
      const inspection = await deps.host.inspectProcess(payload.sessionId, {
        expectedIncarnationId: payload.expectedIncarnationId,
        runningWorkSinceMs: boundary,
        onIdleShellChain: (pids) => {
          idleShellPids = pids
        }
      })
      const runningWork = inspection.runningWork
      if (runningWork !== 'idle') {
        return runningWork === 'running'
          ? { outcome: 'refused', reason: 'running_work' }
          : { outcome: 'refused', reason: 'unverifiable', cause: 'check_failed' }
      }
      const evidence = inspection.foregroundProcessEvidence
      if (evidence?.verdict === 'exited') {
        return { outcome: 'already_exited' }
      }
      if (evidence?.verdict !== 'live' || evidence.fence.platform !== 'posix' || !idleShellPids) {
        return { outcome: 'refused', reason: 'unverifiable', cause: 'check_failed' }
      }
    } catch {
      return { outcome: 'refused', reason: 'unverifiable', cause: 'check_failed' }
    }
  }
  const request: PtyFencedTerminationRequest = {
    ...fences,
    ...(idleGuardStartedAt === undefined
      ? {}
      : { requireIdle: true, idleCheckSinceMs: idleGuardStartedAt })
  }
  const clearPendingInput = (): void => {
    deps.preparations.cancel(payload.sessionId)
    deps.attachments.clearInput(payload.sessionId)
  }
  const termination = idleShellPids
    ? beginTerminalHostFencedTermination(request, {
        ...deps.host.fencedTerminationState,
        idleEvidence: { shellPids: idleShellPids, onCommitting: clearPendingInput }
      })
    : beginTerminalHostFencedTermination(request, deps.host.fencedTerminationState)
  if (!termination.accepted) {
    return termination.result
  }
  if (!idleShellPids) {
    clearPendingInput()
  }
  return termination.completion
}
