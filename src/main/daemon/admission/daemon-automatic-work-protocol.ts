import {
  AUTOMATIC_WORK_RESUME_UNSUPPORTED,
  type AutomaticWorkStatus
} from '../../../shared/terminal/pty/admission/spawn-admission-contract'
import { isUnknownRequestTypeError } from '../endpoint/identity/daemon-endpoint-errors'
import type { DaemonClient } from '../transport/client/daemon-client'
import { DAEMON_ENDPOINT_LOST_MESSAGE } from '../endpoint/publication/daemon-endpoint-ownership'
import type { DaemonAutomaticWorkGuard } from './daemon-automatic-work-guard'

// Handle before session routing; older daemons reject these request types as unknown.
export type AutomaticWorkRequestType = 'automaticWorkStatus' | 'resumeAutomaticWork'

export function automaticWorkRequestType(request: {
  type: string
}): AutomaticWorkRequestType | null {
  return request.type === 'automaticWorkStatus' || request.type === 'resumeAutomaticWork'
    ? request.type
    : null
}

// Recheck endpoint ownership on resume so a replaced daemon cannot rewrite its successor's marker.
export function answerAutomaticWorkRequest(
  request: { type: string; payload?: unknown },
  guard: Pick<DaemonAutomaticWorkGuard, 'handle'>,
  endpoint: { hasLostOwnership(): boolean },
  daemonNonce: string
): ReturnType<DaemonAutomaticWorkGuard['handle']> | undefined {
  const type = automaticWorkRequestType(request)
  if (!type) {
    return undefined
  }
  if (type === 'resumeAutomaticWork') {
    const { payload } = request
    if (
      endpoint.hasLostOwnership() ||
      // Earlier v74 clients sent resume without a payload.
      (payload !== undefined &&
        (typeof payload !== 'object' ||
          payload === null ||
          ('daemonNonce' in payload && payload.daemonNonce !== daemonNonce)))
    ) {
      throw new Error(DAEMON_ENDPOINT_LOST_MESSAGE)
    }
  }
  return { ...guard.handle(type), daemonNonce }
}

export async function requestAutomaticWork<T extends AutomaticWorkStatus>(
  client: DaemonClient,
  type: AutomaticWorkRequestType,
  expectedNonce?: string
): Promise<T | typeof AUTOMATIC_WORK_RESUME_UNSUPPORTED> {
  const daemonNonce = client.getDaemonIdentity()?.launchNonce
  if (!daemonNonce) {
    return AUTOMATIC_WORK_RESUME_UNSUPPORTED
  }
  if (type === 'resumeAutomaticWork' && expectedNonce !== daemonNonce) {
    throw new Error('Terminal host changed. Refresh the status and try again.')
  }
  try {
    const status = await client.request<T>(
      type,
      type === 'resumeAutomaticWork' ? { daemonNonce } : undefined
    )
    return { ...status, daemonNonce }
  } catch (error) {
    // Unsupported requests cannot prove a recorded pause is absent.
    if (isUnknownRequestTypeError(error)) {
      return AUTOMATIC_WORK_RESUME_UNSUPPORTED
    }
    throw error
  }
}
