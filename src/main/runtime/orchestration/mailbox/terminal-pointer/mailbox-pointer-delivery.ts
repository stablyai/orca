/* eslint-disable max-lines -- Why: the pointer-flight class is already at the cap and this guard is a few lines; splitting it would scatter the deferred-flight state it reads. */
import { noteQuestionEdge } from '../../db/messages/question-edges'
import type { PointerDeliveryDependencies } from './mailbox-pointer-delivery-contract'
import {
  hasUnfilteredOrchestrationWaiter,
  selectOrchestrationPointerBatch,
  type OrchestrationMessageWaiter
} from './mailbox-pointer-eligibility'
import {
  isMailboxTerminalAwaitingLiveStatus,
  isMailboxTerminalTakingInput,
  type OrchestrationMailboxTerminal
} from '../routing/mailbox-owner'
import {
  OrchestrationMailboxPointerState,
  type OrchestrationMailboxDeliveryFlight as Flight
} from './mailbox-pointer-state'
import {
  releaseStaleActiveMailboxWatermark,
  releaseStaleDeferredMailboxFlight,
  releaseUnattemptedMailboxPointerFlight,
  resumePendingOrchestrationMailboxPointer,
  terminalOwnsMailbox,
  type StaleDeferredFlightReleaseContext
} from './mailbox-pointer-resume'
import { stageOrchestrationMailboxPointer } from './mailbox-pointer-stage'

export class OrchestrationMailboxPointerDelivery<TWaiter extends OrchestrationMessageWaiter> {
  private readonly state = new OrchestrationMailboxPointerState()
  private readonly staleFlightContext: StaleDeferredFlightReleaseContext

  constructor(private readonly deps: PointerDeliveryDependencies<TWaiter>) {
    this.staleFlightContext = {
      state: this.state,
      deps: this.deps,
      drainParked: (ptyId, parked, excludedMailbox) =>
        this.drainParkedDeliveries(ptyId, parked, excludedMailbox),
      redrive: (mailboxHandle, force) => this.redrive(mailboxHandle, force)
    }
  }

  deliverForHandle(handle: string, reservedTypes?: ReadonlySet<string>): void {
    try {
      const terminal = this.deps.deliveryTarget.resolveTerminal(handle)
      this.deps.wakeSleepingRecipient?.(handle, reservedTypes)
      // Skip ownership resolution, and the reconciliation it schedules, for a terminal deliver() would refuse.
      if (!terminal) {
        return
      }
      if (isMailboxTerminalAwaitingLiveStatus(terminal)) {
        // Why: a restored PTY keeps its idle/working status but has no live observation yet; its mail
        // waited for an unrelated status edge. Recheck instead of dropping the message edge.
        this.deps.armDeliveryRecheck?.(terminal.ptyId)
        return
      }
      if (!isMailboxTerminalTakingInput(terminal)) {
        return
      }
      const mailboxHandle = this.deps.mailboxOwner.resolve(terminal, handle)
      if (mailboxHandle) {
        this.deliver(terminal, { mailboxHandle, reservedTypes })
      }
    } catch {
      // Persisted mail remains available to explicit check or the terminal's next input edge.
    }
  }

  deliver(
    terminal: OrchestrationMailboxTerminal,
    options: {
      mailboxHandle: string
      reservedTypes?: ReadonlySet<string>
      skipTerminalProbe?: boolean
    }
  ): void {
    const db = this.deps.getDb()
    const mailboxHandle = options.mailboxHandle
    const isOwnDirectMailbox = mailboxHandle === terminal.handle
    if (
      !db ||
      (!isOwnDirectMailbox &&
        !mailboxHandle.startsWith('run:') &&
        !mailboxHandle.startsWith('dispatch:'))
    ) {
      return
    }
    const { ptyId } = terminal
    // Gate live, settled input at this shared commit point; refusal parks for recheck instead of dropping mail.
    const settled =
      isMailboxTerminalTakingInput(terminal) &&
      this.deps.isAgentSettledForDelivery(ptyId, new Map([[mailboxHandle, options.reservedTypes]]))
    // A Stop's hold only delays typing: its release redelivers this terminal, so nothing parks behind it.
    if (settled === 'stopping') {
      return
    }
    if (!settled) {
      this.parkRedelivery(mailboxHandle, options.reservedTypes)
      return
    }
    if (this.state.isDeferred(ptyId) && !this.ownsDeferredFlightMailbox(terminal)) {
      releaseStaleDeferredMailboxFlight(this.staleFlightContext, ptyId)
    }
    const deferredEnter = this.state.takeResumableDeferredEnter(ptyId, terminal.lastAgentStatus)
    if (deferredEnter) {
      this.state.parkDelivery(ptyId, mailboxHandle, options.reservedTypes)
      deferredEnter({ deferred: true })
      return
    }
    if (this.state.hasFlight(ptyId)) {
      this.state.parkDelivery(ptyId, mailboxHandle, options.reservedTypes)
      return
    }
    if (
      this.state.hasActiveWatermark(mailboxHandle) &&
      !releaseStaleActiveMailboxWatermark(this.staleFlightContext, mailboxHandle, ptyId)
    ) {
      this.parkRedelivery(mailboxHandle, options.reservedTypes)
      return
    }

    const waiters = this.deps.getMessageWaiters(mailboxHandle)
    if (hasUnfilteredOrchestrationWaiter(waiters)) {
      return
    }
    const pending = db.getPendingMailboxPointerMessages(mailboxHandle)
    if (
      pending.length > 0 &&
      resumePendingOrchestrationMailboxPointer({ deps: this.deps, terminal, messages: pending })
    ) {
      return
    }
    const { messages: unread, heldDeliveryId } = selectOrchestrationPointerBatch({
      db,
      mailboxHandle,
      waiters,
      reservedTypes: options.reservedTypes,
      excludeRunOwnedDirect: isOwnDirectMailbox
    })
    if (unread.length === 0) {
      return
    }
    const newestSequence = unread.at(-1)?.sequence
    if (newestSequence === undefined) {
      return
    }
    if (!this.state.releaseSupersededWatermark(mailboxHandle, newestSequence, ptyId)) {
      return
    }
    if (
      this.deps.deliveryTarget.deferForTerminalProbe(
        ptyId,
        mailboxHandle,
        options.skipTerminalProbe,
        (probedMailbox, reprobe, reservedTypes) =>
          this.redeliverAfterProbe(ptyId, probedMailbox, reprobe, reservedTypes),
        options.reservedTypes
      )
    ) {
      return
    }
    // Every path stages here, async retries included: type only for a mailbox this terminal still owns.
    if (!terminalOwnsMailbox(this.deps.mailboxOwner, terminal, mailboxHandle)) {
      this.parkRedelivery(mailboxHandle, options.reservedTypes)
      this.redrive(mailboxHandle)
      return
    }
    stageOrchestrationMailboxPointer({
      deps: this.deps,
      state: this.state,
      terminal,
      mailboxHandle,
      messages: unread,
      heldDeliveryId,
      newestSequence,
      settle: (ptyId, flight, excludedMailbox) => this.settle(ptyId, flight, excludedMailbox),
      redrive: (redriveMailbox, force) => this.redrive(redriveMailbox, force)
    })
  }

  parkRedelivery(mailboxHandle: string, reservedTypes?: ReadonlySet<string>): void {
    this.state.parkRedelivery(mailboxHandle, reservedTypes)
  }

  retirePty(ptyId: string): void {
    const { flight, releasedMailboxes } = this.state.retirePty(ptyId)
    if (flight) {
      noteQuestionEdge({ kind: 'pane', ptyId })
      releaseUnattemptedMailboxPointerFlight(this.deps.getDb(), ptyId, flight)
    }
    for (const mailboxHandle of releasedMailboxes) {
      this.redrive(mailboxHandle, true)
    }
  }

  observeAgentWorking(ptyId: string): void {
    try {
      // Staged pointer text is already queued in the composer; working is queue-safe.
      if (this.state.hasFlight(ptyId)) {
        this.state.deferFlightIfColdParked(ptyId)
        return
      }
      this.retirePty(ptyId)
      this.deps.getDb()?.releasePendingMailboxPointerForPty(ptyId)
    } catch {
      // Runtime teardown can close the DB before the final PTY frame is drained.
    }
  }

  observeAgentIdle(ptyId: string): void {
    this.state.deferFlightIfColdParked(ptyId)
    if (!this.state.isDeferred(ptyId)) {
      return
    }
    const terminal = this.deps.getTerminal(ptyId)
    if (!terminal || !this.ownsDeferredFlightMailbox(terminal)) {
      releaseStaleDeferredMailboxFlight(this.staleFlightContext, ptyId)
      return
    }
    if (!this.canResumeDeferredEnter(ptyId)) {
      this.deps.armDeliveryRecheck?.(ptyId)
      return
    }
    this.state.takeDeferredEnter(ptyId)?.({ deferred: true })
  }

  markPtyColdParked(ptyId: string): void {
    this.state.markPtyColdParked(ptyId)
  }

  clearPtyColdParked(ptyId: string): void {
    this.state.clearPtyColdParked(ptyId)
  }

  private redeliverAfterProbe(
    ptyId: string,
    mailboxHandle: string,
    reprobe: boolean,
    reservedTypes: ReadonlySet<string> | undefined
  ): void {
    const current = this.deps.getTerminal(ptyId)
    if (current) {
      this.deliver(current, { mailboxHandle, reservedTypes, skipTerminalProbe: !reprobe })
    }
  }

  /** A pointer is staged, being typed, or waiting for its Enter in this terminal. */
  hasFlight(ptyId: string): boolean {
    return this.state.hasFlight(ptyId)
  }

  /** A pointer is being typed into this terminal now; a flight waiting for its agent to rest is not. */
  handingOver(ptyId: string): boolean {
    return this.state.hasFlight(ptyId) && !this.state.isDeferred(ptyId)
  }

  hasDeferredEnter(ptyId: string): boolean {
    return this.state.isDeferred(ptyId)
  }

  private canResumeDeferredEnter(ptyId: string): boolean {
    return this.deps.canResumeDeferredEnter
      ? this.deps.canResumeDeferredEnter(ptyId)
      : !this.deps.isPtyAwaitingUserInput(ptyId)
  }

  private ownsDeferredFlightMailbox(terminal: OrchestrationMailboxTerminal): boolean {
    const mailboxHandle = this.state.deferredMailboxHandle(terminal.ptyId)
    return !mailboxHandle || terminalOwnsMailbox(this.deps.mailboxOwner, terminal, mailboxHandle)
  }

  /** Resumes a deferred Enter directly when its prompt/screen hold has lifted, preserving cold-park rules. */
  resumeDeferredEnter(
    terminal: OrchestrationMailboxTerminal,
    onResumed: () => void,
    onHeld?: () => void
  ): 'resumed' | 'held' | 'none' {
    const { ptyId } = terminal
    if (!this.state.isDeferred(ptyId)) {
      return 'none'
    }
    if (!this.ownsDeferredFlightMailbox(terminal)) {
      releaseStaleDeferredMailboxFlight(this.staleFlightContext, ptyId)
      onResumed()
      return 'none'
    }
    if (!isMailboxTerminalTakingInput(terminal) || !this.canResumeDeferredEnter(ptyId)) {
      if (onHeld) {
        onHeld()
      } else {
        this.deps.armDeliveryRecheck?.(ptyId)
      }
      return 'held'
    }
    const deferredEnter = this.state.takeResumableDeferredEnter(ptyId, terminal.lastAgentStatus)
    if (!deferredEnter) {
      return 'none'
    }
    onResumed()
    deferredEnter({ deferred: true })
    return 'resumed'
  }

  private settle(ptyId: string, flight: Flight, excludedMailbox?: string | null): void {
    const parked = this.state.settleFlight(ptyId, flight)
    noteQuestionEdge({ kind: 'pane', ptyId })
    this.drainParkedDeliveries(ptyId, parked, excludedMailbox)
  }

  private drainParkedDeliveries(
    ptyId: string,
    parked: ReadonlyMap<string, ReadonlySet<string> | undefined> | null,
    excluded?: string | null
  ): void {
    if (!parked) {
      return
    }
    const current = this.deps.getTerminal(ptyId)
    for (const [mailboxHandle, reservedTypes] of parked) {
      if (current && mailboxHandle !== excluded) {
        this.deliver(current, { mailboxHandle, reservedTypes })
      } else {
        this.parkRedelivery(mailboxHandle, reservedTypes)
        if (mailboxHandle !== excluded) {
          this.redrive(mailboxHandle)
        }
      }
    }
  }

  private redrive(mailboxHandle: string, force = false): void {
    const parkedTypes = this.state.takeRedelivery(mailboxHandle, force)
    if (parkedTypes === undefined) {
      return
    }
    queueMicrotask(() => {
      try {
        this.deps.redriveMailbox(mailboxHandle, parkedTypes ?? undefined)
      } catch {
        // Durable mail remains available to explicit check or a later idle edge.
      }
    })
  }
}
