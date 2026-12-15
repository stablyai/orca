import {
  hostAnsweredStatusProbe,
  hostStatusProbe,
  readPairingCandidateStatus
} from '../transport/connection/host-status-probe-operations'
import {
  DEVICE_APPROVAL_TTL_MS,
  type DeviceApprovalRefusal
} from '../../../src/shared/remote-runtime/pairing/device-approval-contract'
import {
  PairingApprovalPendingError,
  PairingApprovalRefusedError,
  PairingCodeRejectedError,
  approvalRefusalOfReply,
  type PairingCandidate,
  type PairingCandidateWinner
} from './pairing-candidate-race'
import { racePairingWithLastResort } from './pairing-direct-candidate'
import type { PairingRelayLogger } from '../diagnostics/connection/pairing-relay-log'

export const PAIRING_APPROVAL_POLL_MS = 3_000
export type AwaitingApprovalListener = (approval: DeviceApprovalRefusal) => void
// The pairing log is the screens' per-attempt record, so they read the code from it.
const AWAITING_APPROVAL_LOG = 'Waiting for approval on the desktop'
const APPROVED_LOG = 'Approved on the desktop'

/** The code to show while the desktop holds this phone; null before and after the wait. */
export function pairingApprovalCodeOf(
  logs: readonly { message: string; detail?: string }[]
): string | null {
  const last = logs.findLast(
    (entry) => entry.message === AWAITING_APPROVAL_LOG || entry.message === APPROVED_LOG
  )
  return last?.message === AWAITING_APPROVAL_LOG ? (last.detail ?? null) : null
}
// Device-clock deadline for an approval wait; the desktop's own expiry normally ends it first.
export const APPROVAL_WAIT_DEADLINE_MS = DEVICE_APPROVAL_TTL_MS + 30_000

/** One re-armable deadline for a pairing attempt. */
export function createPairingDeadline(onExpire: () => void): {
  arm(ms: number): void
  clear(): void
} {
  let timer: ReturnType<typeof setTimeout> | null = null
  const clear = (): void => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }
  return {
    arm: (ms) => {
      clear()
      timer = setTimeout(onExpire, ms)
    },
    clear
  }
}

/** Ends an attempt's deadline and every connection it opened. */
export function releasePairingAttempt(
  deadline: { clear(): void },
  clients: Set<{ close(): void }>
): void {
  deadline.clear()
  for (const client of clients) {
    client.close()
  }
  clients.clear()
}

/** Once a person must act on the desktop, the connect deadline gives way to the approval one. */
export function approvalWaitNotifier(args: {
  deadline: { arm(ms: number): void }
  isDisposed: () => boolean
}): AwaitingApprovalListener {
  let waiting = false
  return () => {
    if (args.isDisposed()) {
      return
    }
    if (!waiting) {
      waiting = true
      args.deadline.arm(APPROVAL_WAIT_DEADLINE_MS)
    }
  }
}

/** Races the pairing paths; a path the desktop holds for approval wins once approved. */
export function raceAwaitingApproval(
  candidates: readonly PairingCandidate[],
  args: {
    lastResort?: (() => PairingCandidate) | null
    isDisposed: () => boolean
    onAwaitingApproval: (approval: DeviceApprovalRefusal) => void
    log: PairingRelayLogger
    pollMs?: number
  }
): Promise<PairingCandidateWinner> {
  return racePairingWithLastResort(candidates, args.lastResort ?? null, args.isDisposed).catch(
    async (error: unknown) => {
      if (!(error instanceof PairingApprovalPendingError)) {
        throw error
      }
      args.log('info', AWAITING_APPROVAL_LOG, error.approval.approvalCode)
      const winner = await awaitPairingApproval({ pending: error, ...args })
      args.log('info', APPROVED_LOG)
      return winner
    }
  )
}

/**
 * Polls the path the desktop is holding until someone there approves this phone, then hands it
 * on as the winner so pairing continues without another scan.
 */
export async function awaitPairingApproval(args: {
  pending: PairingApprovalPendingError
  isDisposed: () => boolean
  onAwaitingApproval: (approval: DeviceApprovalRefusal) => void
  pollMs?: number
  sleep?: (ms: number) => Promise<void>
}): Promise<PairingCandidateWinner> {
  const { candidate } = args.pending
  const sleep = args.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  args.onAwaitingApproval(args.pending.approval)
  for (;;) {
    await sleep(args.pollMs ?? PAIRING_APPROVAL_POLL_MS)
    if (args.isDisposed()) {
      throw new Error('mobile pairing cancelled')
    }
    let reply: Awaited<ReturnType<typeof hostStatusProbe.request>>
    try {
      reply = await hostStatusProbe.request(candidate.client)
    } catch {
      // A dropped probe is retried; the coordinator's deadline ends a wait that never resolves.
      continue
    }
    if (hostAnsweredStatusProbe(reply)) {
      return { ...candidate, status: readPairingCandidateStatus(reply) }
    }
    const approval = approvalRefusalOfReply(reply)
    if (!approval) {
      throw !reply.ok && reply.error.code === 'unauthorized'
        ? new PairingCodeRejectedError()
        : new Error('desktop stopped answering while waiting for approval')
    }
    if (approval.state !== 'pending') {
      throw new PairingApprovalRefusedError(approval)
    }
  }
}

/** Progress re-arms the connect deadline until the desktop holds the phone; then the approval one rules. */
export function pairingDeadlineHooks(
  deadline: { arm(ms: number): void },
  timeoutMs: number,
  isDisposed: () => boolean
): { onProgress: () => void; onAwaitingApproval: AwaitingApprovalListener } {
  let awaitingApproval = false
  const notifyAwaitingApproval = approvalWaitNotifier({ deadline, isDisposed })
  return {
    onProgress: () => {
      if (!awaitingApproval) {
        deadline.arm(timeoutMs)
      }
    },
    onAwaitingApproval: (approval) => {
      awaitingApproval = true
      notifyAwaitingApproval(approval)
    }
  }
}
