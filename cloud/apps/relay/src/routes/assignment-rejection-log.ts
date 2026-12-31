import { AssignmentRejectionLogWindow } from '../assignment/assignment-rejection-log-window.js'
import type { AssignmentAdmissionRejection } from '../assignment/public-admission/public-assignment-admission.js'
import { relayHostLogDigest } from '../observability/relay-host-log-digest.js'
import type { AssignmentAdmissionLane } from '../observability/relay-runtime-observer.js'

const ASSIGNMENT_REJECTION_LOG_WINDOW_MS = 10_000

type AdmissionRejectionLogEntry = {
  route: 'assign' | 'resolve'
  lane: AssignmentAdmissionLane
  hinted: boolean
  relayHostId: string
  reason: AssignmentAdmissionRejection
  retryAfterSeconds?: number
}

export function createAdmissionRejectionLog() {
  // Log host/reason to distinguish isolated failures; bound windows by route:lane:reason to stay bounded across hosts.
  const rejectionLogWindow = new AssignmentRejectionLogWindow<AdmissionRejectionLogEntry>({
    windowMs: ASSIGNMENT_REJECTION_LOG_WINDOW_MS,
    onWindowClosed: ({ suppressed, sample }) => logAssignmentRejection({ ...sample, suppressed })
  })
  return (input: {
    route: 'assign' | 'resolve'
    lane: AssignmentAdmissionLane
    hinted: boolean
    relayHostId: string
    reason: AssignmentAdmissionRejection | undefined
    retryAfterSeconds?: number
  }): void => {
    if (!input.reason) {
      return
    }
    const entry: AdmissionRejectionLogEntry = { ...input, reason: input.reason }
    if (!rejectionLogWindow.admit(`${entry.route}:${entry.lane}:${entry.reason}`, entry)) {
      return
    }
    logAssignmentRejection(entry)
  }
}

// Only window-close logs carry suppressed, excluding the rejection already logged at window open.
export function logAssignmentRejection(input: {
  route: 'assign' | 'assign-verify' | 'resolve'
  lane: AssignmentAdmissionLane | 'none'
  hinted: boolean
  relayHostId: string
  reason: string
  cause?: string
  cell?: string
  suppressed?: number
  retryAfterSeconds?: number
}): void {
  const optionalField = (name: string, value: string | number | undefined): string =>
    value === undefined ? '' : ` ${name}=${value}`
  const host = relayHostLogDigest(input.relayHostId)
  const optionalFields = [
    optionalField('retryAfter', input.retryAfterSeconds),
    optionalField('cause', input.cause),
    optionalField('cell', input.cell),
    optionalField('suppressed', input.suppressed)
  ].join('')
  console.warn(
    `[orca-relay] assignment rejected route=${input.route} lane=${input.lane} hinted=${input.hinted} reason=${input.reason} host=${host}${optionalFields}`
  )
}
