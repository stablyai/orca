import type { DeferredReservedTypesByMailbox } from '../../orchestration/mailbox/terminal-pointer/mailbox-pointer-state'
import { writeOrchestrationPointerWithSettlement } from '../../orchestration/mailbox/terminal-pointer/mailbox-pointer-pty-write'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { TerminalIntentionalStops } from '../stop/terminal-intentional-stops'
import {
  ANNOUNCEMENT_DISMISS_KEY,
  MAX_ANNOUNCEMENT_DISMISS_ATTEMPTS
} from './antigravity-announcement-dismiss'
import type { StatuslessMailAdmissionDeps } from './statusless-agent-mail-readiness'
import { hasAntigravityAnnouncementBanner } from './antigravity-readiness-screen'
import type { LaunchedAgentForeground } from './launched-agent-foreground-verdict'
import type { PtyDeliveryHold } from './terminal-delivery-hold'

type DismissalState = {
  incarnationId: string | null
  attempts: number
  inFlightToken: number | null
  /** Output sequence read just before the last Esc the PTY took; agy's repaint lands past it. */
  escOutputSequence: number | null
}

/** Caps Esc dismissals per PTY incarnation, as worker start caps them per launch: one at a time,
 *  and none until agy has painted after the previous Esc, so a burst of passes sends one Esc. */
export class AntigravityMailAnnouncementDismissals {
  private readonly stateByPtyId = new Map<string, DismissalState>()
  private nextToken = 0

  constructor(
    private readonly outputSequences: { getPtyOutputSequence: (ptyId: string) => number }
  ) {}

  forget(ptyId: string): void {
    this.stateByPtyId.delete(ptyId)
  }

  canBegin(ptyId: string, incarnationId: string | null): boolean {
    const state = this.stateByPtyId.get(ptyId)
    if (state?.incarnationId !== incarnationId) {
      return true
    }
    return (
      state.inFlightToken === null &&
      state.attempts < MAX_ANNOUNCEMENT_DISMISS_ATTEMPTS &&
      (state.escOutputSequence === null ||
        this.outputSequences.getPtyOutputSequence(ptyId) > state.escOutputSequence)
    )
  }

  /** Begin one dismissal, returning its token; callers gate on `canBegin` first. */
  begin(ptyId: string, incarnationId: string | null): number {
    const state = this.stateByPtyId.get(ptyId)
    const attempts = state?.incarnationId === incarnationId ? state.attempts : 0
    const token = ++this.nextToken
    this.stateByPtyId.set(ptyId, {
      incarnationId,
      attempts: attempts + 1,
      inFlightToken: token,
      escOutputSequence: null
    })
    return token
  }

  isCurrent(ptyId: string, token: number): boolean {
    return this.stateByPtyId.get(ptyId)?.inFlightToken === token
  }

  /** Read before writing Esc: agy may repaint before the write settles. */
  readOutputSequence(ptyId: string): number {
    return this.outputSequences.getPtyOutputSequence(ptyId)
  }

  /** End a dismissal; `escOutputSequence` is null when no Esc reached the PTY. */
  finish(ptyId: string, token: number, escOutputSequence: number | null): void {
    const state = this.stateByPtyId.get(ptyId)
    if (state?.inFlightToken === token) {
      state.inFlightToken = null
      state.escOutputSequence = escOutputSequence
    }
  }
}

export type AntigravityMailAnnouncementDismissDeps = Pick<
  StatuslessMailAdmissionDeps,
  'getPty' | 'getPaneTerminalAgent' | 'hasDeliverableMail' | 'readCaughtUpRuledScreen'
> & {
  getController: () => RuntimePtyController | null | undefined
  hasActiveFlight: (ptyId: string) => boolean
  isPtyStopRequested: (ptyId: string) => boolean
  intentionalPtyStops: Pick<TerminalIntentionalStops, 'isReversibleStopInFlight'>
  ptyDeliveryHold: (ptyId: string) => PtyDeliveryHold
  readLaunchedAgentForeground: (
    ptyId: string,
    agent: 'antigravity'
  ) => Promise<LaunchedAgentForeground>
  dismissals: AntigravityMailAnnouncementDismissals
}

/** Deliverable mail waits only on agy's idle notice card: no turn, flight, stop, dialog, survey or draft.
 *  `ptyDeliveryHold` owns the dialog, survey and draft holds; the banner detector requires agy's idle composer. */
function isMailHeldByAnnouncement(
  ptyId: string,
  pty: RuntimePtyWorktreeRecord,
  deps: AntigravityMailAnnouncementDismissDeps,
  reservedByMailbox: DeferredReservedTypesByMailbox | undefined
): boolean {
  if (
    !pty.connected ||
    deps.getPaneTerminalAgent(ptyId) !== 'antigravity' ||
    pty.lastAgentStatus === 'working' ||
    deps.hasActiveFlight(ptyId) ||
    deps.isPtyStopRequested(ptyId) ||
    deps.intentionalPtyStops.isReversibleStopInFlight(ptyId)
  ) {
    return false
  }
  const screen = deps.readCaughtUpRuledScreen(ptyId)
  return (
    !!screen &&
    hasAntigravityAnnouncementBanner(screen.lines) &&
    deps.hasDeliverableMail(ptyId, reservedByMailbox) &&
    deps.ptyDeliveryHold(ptyId) === null
  )
}

/** Esc an idle agy startup notice card (`esc to dismiss`) holding queued mail; the delivery pass's
 *  own recheck picks the mail up once agy repaints its composer. */
export function dismissAntigravityMailAnnouncement(
  ptyId: string,
  deps: AntigravityMailAnnouncementDismissDeps,
  reservedByMailbox: DeferredReservedTypesByMailbox | undefined
): void {
  const pty = deps.getPty(ptyId)
  if (
    !pty ||
    !deps.dismissals.canBegin(ptyId, pty.incarnationId) ||
    !isMailHeldByAnnouncement(ptyId, pty, deps, reservedByMailbox)
  ) {
    return
  }
  const { incarnationId } = pty
  const token = deps.dismissals.begin(ptyId, incarnationId)
  void (async () => {
    let escOutputSequence: number | null = null
    try {
      const foreground = await deps
        .readLaunchedAgentForeground(ptyId, 'antigravity')
        .catch(() => 'unknown')
      const currentPty = deps.getPty(ptyId)
      // Re-verify after the async probe: a superseded probe, a turn, a dialog or a draft never gets Esc.
      if (
        foreground === 'shell' ||
        !deps.dismissals.isCurrent(ptyId, token) ||
        currentPty?.incarnationId !== incarnationId ||
        !isMailHeldByAnnouncement(ptyId, currentPty, deps, reservedByMailbox)
      ) {
        return
      }
      const outputSequenceBeforeEsc = deps.dismissals.readOutputSequence(ptyId)
      const settlement = await Promise.resolve(
        writeOrchestrationPointerWithSettlement({
          ptyId,
          data: ANNOUNCEMENT_DISMISS_KEY,
          controller: deps.getController()
        })
      ).catch(() => null)
      if (settlement?.outcome !== 'refused') {
        escOutputSequence = outputSequenceBeforeEsc
      }
    } finally {
      deps.dismissals.finish(ptyId, token, escOutputSequence)
    }
  })().catch(() => undefined)
}
