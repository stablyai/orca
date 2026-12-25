/**
 * Reads a drain step's output: an inspect's auth payload, and a failed step without letting its
 * stdout, which can hold the auth files, escape.
 */
import { errorMessage } from '../../../shared/errors/error-message'
import { isWslHostFailureExitCode } from '../../wsl/execution/wsl-process-failure'
import { INSPECT_STARTED_MARKER } from './legacy-wsl-runtime-auth-drain-scripts'
import type {
  LegacyWslAuthDrainStartOptions,
  LegacyWslAuthDrainStatus
} from './legacy-wsl-auth-drain-outcomes'
import { decodeWslBase64Payload } from '../runtime-home/wsl/wsl-codex-auth-batch-reader'

type DrainStepResult = { code: number | null; stdout: string; stderr: string; timedOut: boolean }

const DETAIL_LIMIT = 300
const WSL_ERROR_CODE = /\bWsl\/[A-Za-z0-9_/]{1,100}/

/** wsl.exe failed before the inspect's first statement printed its marker, so no recovery ran. */
export function inspectNeverStarted(result: DrainStepResult): boolean {
  return (
    !result.timedOut &&
    isWslHostFailureExitCode(result.code) &&
    !result.stderr.trim() &&
    !result.stdout.includes(INSPECT_STARTED_MARKER)
  )
}

/**
 * wsl.exe failed before the guest ran the inspect, so its crash recovery never started. Recovery is
 * idempotent and reruns on the next drain; until then a launch may use the destination's older auth.
 */
export class LegacyWslAuthInspectUnavailableError extends Error {}

/** The same, right after an inspect that timed out: that killed wsl.exe while the distro booted. */
export class LegacyWslKilledBootError extends LegacyWslAuthInspectUnavailableError {}

/** WSL did not get as far as the inspect's first statement within its limit. */
export class LegacyWslInspectNotStartedError extends Error {
  /** `startsAnyway`: without a wait this launch would have gone on, so an `unknown` never stops it. */
  constructor(
    message: string,
    readonly startsAnyway = false
  ) {
    super(message)
  }
}

/** With `unknownError`, a drain that can't rule out an older login refuses; else it is only logged. */
export function refuseUnknown(
  task: Promise<LegacyWslAuthDrainStatus>,
  { unknownError, paneStartWatch }: LegacyWslAuthDrainStartOptions
): Promise<void> {
  const refuse = (): never => {
    // Plain, so that a pane which joined doesn't take it for a slow start of its own and wait again.
    throw new Error(errorMessage(unknownError))
  }
  return task.then(
    (status) => {
      if (status === 'unknown' && unknownError) {
        refuse()
      }
    },
    (error) => {
      const unavailable = error instanceof LegacyWslAuthInspectUnavailableError
      if (unknownError && (unavailable || error instanceof LegacyWslInspectNotStartedError)) {
        refuse()
      }
      if (!unavailable) {
        throw error
      }
      if (error instanceof LegacyWslKilledBootError && paneStartWatch?.signal.aborted === false) {
        throw new LegacyWslInspectNotStartedError(error.message, true)
      }
      console.warn('[codex-wsl-auth-drain] Legacy runtime auth drain deferred:', error.message)
    }
  )
}

/** Inspect's payload after its marker line, or null when the marker does not open it. */
export function inspectPayload(stdout: string): string | null {
  const opening = `${INSPECT_STARTED_MARKER}\n`
  return stdout.startsWith(opening) ? stdout.slice(opening.length) : null
}

/** stderr, else wsl.exe's error code from an inspect no guest ran; never other stdout. */
export function describeDrainStepFailure(
  step: string,
  result: DrainStepResult,
  stdoutIsWslExeOnly = false
): string {
  const wslCode = stdoutIsWslExeOnly ? WSL_ERROR_CODE.exec(result.stdout)?.[0] : undefined
  const detail = result.stderr.trim().slice(0, DETAIL_LIMIT) || wslCode
  return `Legacy WSL auth drain ${step} failed (${result.timedOut ? 'timeout' : `exit ${result.code}`})${detail ? `: ${detail}` : ''}`
}

export function assertSuccessfulDrainStep(
  step: string,
  result: { code: number | null; stdout: string; stderr: string; timedOut: boolean }
): void {
  if (result.code === 0 && !result.timedOut) {
    return
  }
  throw new Error(describeDrainStepFailure(step, result))
}

export type LegacyWslRuntimeInspection = {
  authContents: string
  credentials: { kind: 'missing' } | { kind: 'present'; contents: string }
}

/** The inspected auth and credentials, or null when the payload doesn't parse. */
export function parseLegacyRuntimeInspection(stdout: string): LegacyWslRuntimeInspection | null {
  const [authBase64, credentialsKind, credentialsBase64] = stdout.split('\n')
  const authContents = decodeWslBase64Payload(authBase64 ?? '')
  if (authContents === null) {
    return null
  }
  if (credentialsKind === 'missing') {
    return { authContents, credentials: { kind: 'missing' } }
  }
  if (credentialsKind !== 'present') {
    return null
  }
  const credentialsContents = decodeWslBase64Payload(credentialsBase64 ?? '')
  if (!credentialsContents || !isJsonObject(credentialsContents)) {
    return null
  }
  return { authContents, credentials: { kind: 'present', contents: credentialsContents } }
}

function isJsonObject(contents: string): boolean {
  try {
    const value = JSON.parse(contents) as unknown
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
  } catch {
    return false
  }
}
