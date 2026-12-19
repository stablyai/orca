import { noteQuestionEdge } from '../../db/messages/question-edges'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type {
  OrchestrationMailboxPointerMessage,
  PointerDeliveryDependencies
} from './mailbox-pointer-delivery-contract'
import {
  isMailboxTerminalTakingInput,
  type OrchestrationMailboxTerminal
} from '../routing/mailbox-owner'
import type {
  OrchestrationMailboxDeliveryFlight,
  OrchestrationMailboxPointerState
} from './mailbox-pointer-state'
import {
  MAILBOX_POINTER_ENTER_ATTEMPTED,
  MAILBOX_POINTER_RESERVED,
  MAILBOX_POINTER_WRITE_ATTEMPTED
} from '../../db/messages/mailbox-pointer-enter-state'

/** Classifies persisted pointer reservations against the terminal's current process; it owns no live flight. */
export function resumePendingOrchestrationMailboxPointer(args: {
  deps: Pick<PointerDeliveryDependencies<never>, 'getDb' | 'resolveSubmitTarget'>
  terminal: OrchestrationMailboxTerminal
  messages: readonly OrchestrationMailboxPointerMessage[]
}): boolean {
  const { ptyId } = args.terminal
  const newestSequence = args.messages.at(-1)?.sequence
  const expectedTarget = args.deps.resolveSubmitTarget(ptyId)
  const staged = args.messages[0]
  const messageIds = args.messages.map((message) => message.id)
  const phases = new Set(args.messages.map((message) => message.pointer_enter_pending))
  const persistedTarget = staged?.pointer_pty_id
    ? {
        ptyId: staged.pointer_pty_id,
        processIncarnation: staged.pointer_process_incarnation ?? ''
      }
    : null
  if (
    newestSequence === undefined ||
    !expectedTarget ||
    !staged ||
    staged.pointer_pty_id !== ptyId ||
    staged.pointer_process_incarnation !== expectedTarget.processIncarnation ||
    args.messages.some(
      (message) =>
        message.pointer_pty_id !== staged.pointer_pty_id ||
        message.pointer_process_incarnation !== staged.pointer_process_incarnation
    )
  ) {
    const db = args.deps.getDb()
    if (db) {
      const byTarget = new Map<
        string,
        { target: { ptyId: string; processIncarnation: string }; ids: string[] }
      >()
      for (const message of args.messages) {
        if (!message.pointer_pty_id || !message.pointer_process_incarnation) {
          continue
        }
        const key = `${message.pointer_pty_id}\u0000${message.pointer_process_incarnation}`
        const group = byTarget.get(key) ?? {
          target: {
            ptyId: message.pointer_pty_id,
            processIncarnation: message.pointer_process_incarnation
          },
          ids: []
        }
        group.ids.push(message.id)
        byTarget.set(key, group)
      }
      for (const group of byTarget.values()) {
        db.releaseMailboxPointerEnter(group.ids, group.target, [
          MAILBOX_POINTER_RESERVED,
          MAILBOX_POINTER_WRITE_ATTEMPTED,
          MAILBOX_POINTER_ENTER_ATTEMPTED
        ])
      }
    }
    return false
  }
  if (phases.size !== 1 || !phases.has(MAILBOX_POINTER_RESERVED)) {
    // Same-incarnation recovery cannot tell whether pointer text or Enter reached the PTY.
    args.deps
      .getDb()
      ?.settleMailboxPointerEnter(messageIds, persistedTarget!, [
        MAILBOX_POINTER_WRITE_ATTEMPTED,
        MAILBOX_POINTER_ENTER_ATTEMPTED
      ])
    return true
  }
  args.deps
    .getDb()
    ?.releaseMailboxPointerEnter(messageIds, persistedTarget!, [MAILBOX_POINTER_RESERVED])
  return false
}

export function releaseUnattemptedMailboxPointerFlight(
  db: OrchestrationDb | null,
  ptyId: string,
  flight: OrchestrationMailboxDeliveryFlight
): void {
  if (flight.enterTimer != null) {
    clearTimeout(flight.enterTimer)
  }
  if (!flight.stagedMessageIds.length) {
    return
  }
  if (db && flight.processIncarnation) {
    // Release only phases that provably never sent Enter; an attempted Enter may already have landed.
    db.releaseMailboxPointerEnter(
      flight.stagedMessageIds,
      { ptyId, processIncarnation: flight.processIncarnation },
      [MAILBOX_POINTER_RESERVED, MAILBOX_POINTER_WRITE_ATTEMPTED]
    )
  } else {
    db?.markAsUndelivered(flight.stagedMessageIds)
  }
}

export type StaleDeferredFlightReleaseContext = {
  state: OrchestrationMailboxPointerState
  deps: Pick<PointerDeliveryDependencies<never>, 'getDb' | 'getTerminal' | 'mailboxOwner'>
  drainParked: (
    ptyId: string,
    parked: ReadonlyMap<string, ReadonlySet<string> | undefined> | null,
    excludedMailbox?: string | null
  ) => void
  redrive: (mailboxHandle: string, force?: boolean) => void
}

export function terminalOwnsMailbox(
  mailboxOwner: PointerDeliveryDependencies<never>['mailboxOwner'],
  terminal: OrchestrationMailboxTerminal,
  mailboxHandle: string
): boolean {
  return mailboxOwner.resolve(terminal, mailboxHandle, { routeDirectMail: false }) === mailboxHandle
}

export function releaseStaleDeferredMailboxFlight(
  context: StaleDeferredFlightReleaseContext,
  ptyId: string,
  options: { expectedFlight?: OrchestrationMailboxDeliveryFlight; redriveMailbox?: boolean } = {}
): void {
  const released = context.state.releaseDeferredFlight(ptyId, options.expectedFlight)
  if (!released) {
    return
  }
  noteQuestionEdge({ kind: 'pane', ptyId })
  releaseUnattemptedMailboxPointerFlight(context.deps.getDb(), ptyId, released.flight)
  context.drainParked(ptyId, released.parked, released.mailboxHandle)
  if (options.redriveMailbox !== false && released.mailboxHandle) {
    context.redrive(released.mailboxHandle, true)
  }
}

export function resumeDeferredMailboxPointerEnter(args: {
  state: OrchestrationMailboxPointerState
  context: StaleDeferredFlightReleaseContext
  deps: Pick<
    PointerDeliveryDependencies<never>,
    'canResumeDeferredEnter' | 'isPtyAwaitingUserInput' | 'armDeliveryRecheck'
  >
  terminal: OrchestrationMailboxTerminal
  onResumed: () => void
  onHeld?: () => void
}): 'resumed' | 'held' | 'none' {
  const { ptyId } = args.terminal
  if (!args.state.isDeferred(ptyId)) {
    return 'none'
  }
  const mailboxHandle = args.state.deferredMailboxHandle(ptyId)
  if (
    mailboxHandle &&
    !terminalOwnsMailbox(args.context.deps.mailboxOwner, args.terminal, mailboxHandle)
  ) {
    releaseStaleDeferredMailboxFlight(args.context, ptyId)
    args.onResumed()
    return 'none'
  }
  const canResume = args.deps.canResumeDeferredEnter
    ? args.deps.canResumeDeferredEnter(ptyId)
    : !args.deps.isPtyAwaitingUserInput(ptyId)
  if (!isMailboxTerminalTakingInput(args.terminal) || !canResume) {
    if (args.onHeld) {
      args.onHeld()
    } else {
      args.deps.armDeliveryRecheck?.(ptyId)
    }
    return 'held'
  }
  const deferredEnter = args.state.takeResumableDeferredEnter(ptyId, args.terminal.lastAgentStatus)
  if (!deferredEnter) {
    return 'none'
  }
  args.onResumed()
  deferredEnter({ deferred: true })
  return 'resumed'
}

export function releaseStaleActiveMailboxWatermark(
  context: StaleDeferredFlightReleaseContext,
  mailboxHandle: string,
  callerPtyId: string
): boolean {
  const owner = context.state.deferredActiveWatermarkOwner(mailboxHandle, callerPtyId)
  const ownerTerminal = owner ? context.deps.getTerminal(owner.ptyId) : null
  if (
    !owner ||
    (ownerTerminal && terminalOwnsMailbox(context.deps.mailboxOwner, ownerTerminal, mailboxHandle))
  ) {
    return false
  }
  releaseStaleDeferredMailboxFlight(context, owner.ptyId, {
    expectedFlight: owner.flight,
    redriveMailbox: false
  })
  return !context.state.hasActiveWatermark(mailboxHandle)
}
