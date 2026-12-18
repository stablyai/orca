import { terminalOwnsMailbox } from './mailbox-pointer-resume'
import { formatMessagePointer } from '../formatting/message-formatting'
import type {
  OrchestrationMailboxPointerMessage,
  PointerDeliveryDependencies
} from './mailbox-pointer-delivery-contract'
import {
  shouldReleaseOrchestrationPointer,
  type OrchestrationMessageWaiter
} from './mailbox-pointer-eligibility'
import {
  MAILBOX_POINTER_RESERVED,
  MAILBOX_POINTER_WRITE_ATTEMPTED
} from '../../db/messages/mailbox-pointer-enter-state'
import {
  isMailboxTerminalTakingInput,
  type OrchestrationMailboxTerminal
} from '../routing/mailbox-owner'
import type {
  OrchestrationMailboxDeliveryFlight,
  OrchestrationMailboxPointerState
} from './mailbox-pointer-state'
import {
  submitOrchestrationMailboxPointer,
  type OrchestrationMailboxPointerSubmitTarget
} from './mailbox-pointer-submit'

import {
  isSettledWrite,
  type WriteSettlement
} from '../../../../../shared/terminal/pty/lifecycle/pty-write-settlement'

const DEFAULT_POINTER_ENTER_DELAY_MS = 500

function pointerEnterDelayMs(hostDelayMs: number | null): number {
  const configured = Number(process.env.ORCA_E2E_ORCHESTRATION_POINTER_ENTER_DELAY_MS)
  return Number.isFinite(configured) && configured >= 1 && configured <= 60_000
    ? configured
    : (hostDelayMs ?? DEFAULT_POINTER_ENTER_DELAY_MS)
}

type StagePointerArgs<TWaiter extends OrchestrationMessageWaiter> = {
  deps: PointerDeliveryDependencies<TWaiter>
  state: OrchestrationMailboxPointerState
  terminal: OrchestrationMailboxTerminal
  mailboxHandle: string
  messages: readonly OrchestrationMailboxPointerMessage[]
  heldDeliveryId?: string
  newestSequence: number
  settle: (
    ptyId: string,
    flight: OrchestrationMailboxDeliveryFlight,
    excludedMailbox?: string | null
  ) => void
  redrive: (mailboxHandle: string, force?: boolean) => void
}

export function stageOrchestrationMailboxPointer<TWaiter extends OrchestrationMessageWaiter>(
  args: StagePointerArgs<TWaiter>
): void {
  const { ptyId } = args.terminal
  const expectedTarget = args.deps.resolveSubmitTarget(ptyId)
  if (!expectedTarget) {
    return
  }
  const db = args.deps.getDb()
  const reservationTarget = {
    ptyId,
    processIncarnation: expectedTarget.processIncarnation
  }
  if (
    !db ||
    shouldReleaseOrchestrationPointer(
      db,
      args.mailboxHandle,
      args.messages,
      args.deps.getMessageWaiters(args.mailboxHandle)
    )
  ) {
    return
  }
  const flight = args.state.beginFlight(ptyId)
  flight.processIncarnation = expectedTarget.processIncarnation
  flight.mailboxHandle = args.mailboxHandle
  flight.stagedMessageIds = args.messages.map((message) => message.id)
  try {
    if (!db.stageMailboxPointerEnter(flight.stagedMessageIds, reservationTarget)) {
      args.settle(ptyId, flight)
      // A reservation conflict must still drain parks left by earlier flights.
      args.redrive(args.mailboxHandle)
      return
    }
  } catch {
    // The reservation may already be durable; recovery decides whether redrive is safe.
    args.settle(ptyId, flight)
    return
  }
  // The watermark must not outlive its DB reservation or concurrent delivery stays parked.
  args.state.setWatermark(args.mailboxHandle, args.newestSequence, ptyId, flight)
  const pointer = formatMessagePointer(
    args.messages.length,
    args.mailboxHandle,
    args.deps.getCliCommand(expectedTarget.terminal.handle),
    args.heldDeliveryId,
    expectedTarget.terminal.handle
  )
  let expectedPhase = MAILBOX_POINTER_RESERVED
  const current = () => args.state.isCurrentFlight(ptyId, flight) && args.deps.getDb() === db
  const markWriteAttempted = () => {
    if (!db.markMailboxPointerWriteAttempted(flight.stagedMessageIds, reservationTarget)) {
      return false
    }
    expectedPhase = MAILBOX_POINTER_WRITE_ATTEMPTED
    return true
  }
  // Only `refused` proves no bytes left, so only `refused` may release the reservation.
  const settlePointerWrite = (settlement: WriteSettlement): void => {
    // Direct controllers may report handoff without invoking the queue guard.
    const handedOff =
      settlement.outcome === 'accepted' ||
      (settlement.outcome === 'unverifiable' && settlement.bytesHandedToTransport)
    if (
      handedOff &&
      expectedPhase === MAILBOX_POINTER_RESERVED &&
      (!current() || !markWriteAttempted())
    ) {
      preserveAmbiguousWrite()
      return
    }
    if (settlement.outcome === 'unverifiable') {
      preserveAmbiguousWrite()
      return
    }
    finishPointerWriteAndStageEnter(
      args,
      ptyId,
      flight,
      expectedTarget,
      settlement,
      expectedPhase,
      pointer,
      pointerEnterDelayMs(args.deps.getWindowsPointerEnterDelayMs(ptyId, pointer))
    )
  }
  const preserveAmbiguousWrite = (): void => {
    if (!args.state.isCurrentFlight(ptyId, flight)) {
      return
    }
    args.state.deactivateWatermark(args.mailboxHandle, args.newestSequence, ptyId, flight)
    args.settle(ptyId, flight)
  }
  flight.typedInputRevisionAtWrite = args.deps.readTypedInputRevision?.(ptyId)
  try {
    const writeResult = args.deps.writePty(ptyId, pointer, () => {
      const { deps, mailboxHandle } = args
      if (!current()) {
        return false
      }
      const target = deps.resolveSubmitTarget(ptyId)
      return (
        target?.processIncarnation === expectedTarget.processIncarnation &&
        target.terminal.handle === expectedTarget.terminal.handle &&
        isMailboxTerminalTakingInput(target.terminal) &&
        deps.readTypedInputRevision?.(ptyId) === flight.typedInputRevisionAtWrite &&
        !deps.isPtyAwaitingUserInput(ptyId) &&
        deps.isAgentSettledForDelivery(ptyId) === true &&
        terminalOwnsMailbox(deps.mailboxOwner, target.terminal, mailboxHandle) &&
        !shouldReleaseOrchestrationPointer(
          db,
          mailboxHandle,
          args.messages,
          deps.getMessageWaiters(mailboxHandle)
        ) &&
        markWriteAttempted()
      )
    })
    if (isSettledWrite(writeResult)) {
      settlePointerWrite(writeResult)
      return
    }
    void writeResult.then(settlePointerWrite).catch(preserveAmbiguousWrite)
  } catch {
    preserveAmbiguousWrite()
  }
}

function finishPointerWriteAndStageEnter<TWaiter extends OrchestrationMessageWaiter>(
  args: StagePointerArgs<TWaiter>,
  ptyId: string,
  flight: OrchestrationMailboxDeliveryFlight,
  expectedTarget: OrchestrationMailboxPointerSubmitTarget,
  settlement: Extract<WriteSettlement, { outcome: 'accepted' | 'refused' }>,
  expectedPhase: number,
  pointer: string,
  enterDelayMs: number
): void {
  let delayedSettle = false
  try {
    if (!args.state.isCurrentFlight(ptyId, flight)) {
      return
    }
    const db = args.deps.getDb()
    if (settlement.outcome === 'refused') {
      db?.releaseMailboxPointerEnter(
        flight.stagedMessageIds,
        { ptyId, processIncarnation: expectedTarget.processIncarnation },
        [expectedPhase]
      )
      args.deps.armDeliveryRecheck?.(ptyId)
      if (args.state.clearWatermark(args.mailboxHandle, args.newestSequence, ptyId, flight)) {
        // A delivery parked behind this watermark has to drain now that it is gone.
        args.redrive(args.mailboxHandle)
      }
      return
    }
    const earliestEnterAt = performance.now() + enterDelayMs
    const runSubmit = (submitOptions?: { deferred?: boolean }): void =>
      submitOrchestrationMailboxPointer(
        {
          mailboxOwner: args.deps.mailboxOwner,
          state: args.state,
          getDb: args.deps.getDb,
          resolveSubmitTarget: args.deps.resolveSubmitTarget,
          isLeafPtyProvenAbsent: args.deps.isLeafPtyProvenAbsent,
          isPtyAwaitingUserInput: args.deps.isPtyAwaitingUserInput,
          preparePtyScreenBeforeEnter: args.deps.preparePtyScreenBeforeEnter,
          isPtyBlockedBeforeEnter: args.deps.isPtyBlockedBeforeEnter,
          canResumeDeferredEnter: args.deps.canResumeDeferredEnter,
          readTypedInputRevision: args.deps.readTypedInputRevision,
          verifyDeferredPointerInComposer: args.deps.verifyDeferredPointerInComposer,
          armDeliveryRecheck: args.deps.armDeliveryRecheck,
          writePty: args.deps.writePty,
          armSubmitCheck: args.deps.armSubmitCheck,
          reportHeldNotice: args.deps.reportHeldNotice,
          settle: args.settle,
          redrive: args.redrive
        },
        {
          mailboxHandle: args.mailboxHandle,
          messages: args.messages,
          newestSequence: args.newestSequence,
          pointer,
          ptyId,
          flight,
          expectedTarget,
          resumedFromDeferral: submitOptions?.deferred === true
        }
      )
    const submitEnter = (submitOptions?: { deferred?: boolean }): void => {
      const remainingMs = Math.ceil(earliestEnterAt - performance.now())
      if (remainingMs <= 0) {
        runSubmit(submitOptions)
        return
      }
      flight.submitEnter = submitEnter
      flight.enterTimer = setTimeout(() => {
        flight.enterTimer = null
        flight.submitEnter = null
        runSubmit(submitOptions)
      }, remainingMs)
    }
    flight.submitEnter = submitEnter
    const canResumeDeferred = args.deps.canResumeDeferredEnter
      ? args.deps.canResumeDeferredEnter(ptyId)
      : !args.deps.isPtyAwaitingUserInput(ptyId)
    if (flight.idleObservedWhileDeferred && canResumeDeferred) {
      args.state.takeDeferredEnter(ptyId)
    }
    if (flight.idleObservedWhileDeferred && !canResumeDeferred) {
      args.deps.armDeliveryRecheck?.(ptyId)
    }
    delayedSettle = true
    if (!flight.deferredUntilIdle) {
      submitEnter()
    }
  } finally {
    if (!delayedSettle) {
      args.settle(ptyId, flight)
    }
  }
}
