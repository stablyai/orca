import { formatMessagePointer } from '../formatting/message-formatting'
import type {
  OrchestrationMailboxPointerMessage,
  PointerDeliveryDependencies
} from './mailbox-pointer-delivery-contract'
import {
  shouldReleaseOrchestrationPointer,
  type OrchestrationMessageWaiter
} from './mailbox-pointer-eligibility'
import type { OrchestrationMailboxTerminal } from '../routing/mailbox-owner'
import type {
  OrchestrationMailboxDeliveryFlight,
  OrchestrationMailboxPointerState
} from './mailbox-pointer-state'
import { MAILBOX_POINTER_WRITE_ATTEMPTED } from '../../db/messages/mailbox-pointer-enter-state'
import {
  REFUSED_PROMPT_RETRY_MS,
  submitPointerThroughChannel,
  type AgentPromptChannel
} from './mailbox-pointer-channel-submit'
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
    if (
      !db.stageMailboxPointerEnter(flight.stagedMessageIds, reservationTarget) ||
      !db.markMailboxPointerWriteAttempted(flight.stagedMessageIds, reservationTarget)
    ) {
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
  // Formatted inside the hand-off's try below; a throw there releases the reservation.
  let pointer = ''
  let channel: AgentPromptChannel | null = null
  // Only `refused` proves no bytes left, so only `refused` may release the reservation.
  const settlePointerWrite = (settlement: WriteSettlement): void => {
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
  // Nothing has reached the agent yet: release the reservation and retry after a pause.
  const releaseBeforeHandoff = (): void => {
    try {
      args.deps
        .getDb()
        ?.releaseMailboxPointerEnter(flight.stagedMessageIds, reservationTarget, [
          MAILBOX_POINTER_WRITE_ATTEMPTED
        ])
    } catch {
      // Runtime teardown can close the DB; recovery revalidates the reservation.
    }
    if (args.state.clearWatermark(args.mailboxHandle, args.newestSequence, ptyId, flight)) {
      setTimeout(() => args.redrive(args.mailboxHandle, true), REFUSED_PROMPT_RETRY_MS).unref?.()
    }
    args.settle(ptyId, flight)
  }
  try {
    pointer = formatMessagePointer(
      args.messages.length,
      args.mailboxHandle,
      args.deps.getCliCommand(expectedTarget.terminal.handle),
      args.heldDeliveryId,
      expectedTarget.terminal.handle
    )
    channel = args.deps.resolvePromptChannel?.(args.terminal) ?? null
  } catch {
    releaseBeforeHandoff()
    return
  }
  try {
    if (channel) {
      submitPointerThroughChannel({
        channel,
        text: pointer,
        ptyId,
        processIncarnation: expectedTarget.processIncarnation,
        terminalHandle: expectedTarget.terminal.handle,
        mailboxHandle: args.mailboxHandle,
        newestSequence: args.newestSequence,
        flight,
        state: args.state,
        getDb: args.deps.getDb,
        settle: args.settle,
        redrive: args.redrive,
        ownsMailbox: () => {
          const target = args.deps.resolveSubmitTarget(ptyId)
          return (
            target?.terminal.handle === expectedTarget.terminal.handle &&
            target.processIncarnation === expectedTarget.processIncarnation &&
            args.deps.mailboxOwner.resolve(target.terminal, args.mailboxHandle) ===
              args.mailboxHandle
          )
        }
      })
      return
    }
    // The hold may have admitted this mail for a channel that went stale since, skipping its draft check.
    if (args.deps.isPtyHeldForTypedPointer?.(ptyId)) {
      releaseBeforeHandoff()
      return
    }
    flight.typedInputRevisionAtWrite = args.deps.readTypedInputRevision?.(ptyId)
    const writeResult = args.deps.writePty(ptyId, pointer)
    if (isSettledWrite(writeResult)) {
      settlePointerWrite(writeResult)
      return
    }
    void writeResult.then(settlePointerWrite, preserveAmbiguousWrite).catch(() => undefined)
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
      db?.markAsUndelivered(flight.stagedMessageIds)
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
