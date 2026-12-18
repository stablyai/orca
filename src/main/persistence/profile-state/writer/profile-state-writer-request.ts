import { ProfileStateWriterError } from './profile-state-writer-errors'
import { startProfileStateWriterSlowWarning } from './profile-state-writer-slow-warning'
import type {
  ProfileStateWriterCommand,
  ProfileStateWriterResponse
} from './profile-state-writer-protocol'

export const PROFILE_STATE_WRITER_REQUEST_TIMEOUT_MS = 60_000

/** A thread can stay alive without replying; bound the wait so saving failure is reported. */
export function resolveProfileStateWriterRequestTimeoutMs(
  env: NodeJS.ProcessEnv = process.env
): number {
  const requested = Math.floor(Number(env.ORCA_PROFILE_WRITER_REQUEST_TIMEOUT_MS))
  return Number.isFinite(requested) && requested > 0
    ? requested
    : PROFILE_STATE_WRITER_REQUEST_TIMEOUT_MS
}

export function profileStateWriterTimeoutError(
  command: string,
  timeoutMs: number
): ProfileStateWriterError {
  return new ProfileStateWriterError(
    'profile-state-writer-timeout',
    `Profile state writer did not answer ${command} within ${timeoutMs} ms`,
    command === 'initialize' ? 'known-failure' : 'indeterminate'
  )
}

export type ProfileStateWriterConnectionOptions = {
  workerPath?: string
  /** One diagnostic warning; delay alone never fails the request. */
  slowWarningMs?: number
  /** A live thread that never replies is a fault; see PROFILE_STATE_WRITER_REQUEST_TIMEOUT_MS. */
  requestTimeoutMs?: number
  onFailure?: (error: Error) => void
  onSaveDelayChanged?: (delayed: boolean) => void
  onSlowInitialization?: () => void
  reportInitializationFailure?: boolean
  /** Monotonic clock; replace in tests to model stalled main loops. */
  clock?: () => number
}

export type SuccessfulProfileStateWriterResponse = Extract<ProfileStateWriterResponse, { ok: true }>
export type PendingProfileStateWriterRequest = {
  id: number
  command: ProfileStateWriterCommand['command'] | 'initialize'
  promise: Promise<SuccessfulProfileStateWriterResponse>
  resolve: (response: SuccessfulProfileStateWriterResponse) => void
  reject: (error: Error) => void
  clearSlowWarning: () => void
  clearRequestTimeout: () => void
}

export function isExpectedProfileStateWriterSuccess(
  command: PendingProfileStateWriterRequest['command'],
  response: SuccessfulProfileStateWriterResponse,
  previousRevision: number
): boolean {
  const mayWrite = command.startsWith('write-')
  return (
    response.revision >= previousRevision &&
    response.revision <= previousRevision + (mayWrite ? 1 : 0)
  )
}

/** Slowness warns; only a matching reply, timeout, or real fault settles the request. */
export function createProfileStateWriterRequest(
  id: number,
  command: PendingProfileStateWriterRequest['command'],
  slowWarningMs: number,
  diagnostics: {
    acknowledgedRevision: number
    now?: () => number
    onSlow?: () => void
    requestTimeoutMs: number
    onTimeout: () => void
  }
): PendingProfileStateWriterRequest {
  const clearSlowWarning = startProfileStateWriterSlowWarning({
    warningMs: slowWarningMs,
    phase: 'awaiting-reply',
    now: diagnostics.now,
    onSlow: diagnostics.onSlow,
    request: {
      command,
      requestId: id,
      acknowledgedRevision: diagnostics.acknowledgedRevision
    }
  })
  const canceled = Promise.withResolvers<void>()
  const timer = setTimeout(diagnostics.onTimeout, diagnostics.requestTimeoutMs)
  timer.unref?.()
  void canceled.promise.then(() => clearTimeout(timer))
  return {
    id,
    command,
    ...Promise.withResolvers<SuccessfulProfileStateWriterResponse>(),
    clearSlowWarning,
    clearRequestTimeout: () => canceled.resolve()
  }
}
