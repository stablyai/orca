import type { OrchestrationDb } from '../../db/orchestration-db'
import type { MessageType } from '../../db/orchestration-records'
import { isAgentInterruptKeyPress } from '../../../../../shared/terminal/input/agent-interrupt-key'
import type { TerminalRunFactsRegister } from '../../../terminal/lifecycle/terminal-run-facts'
import { foldsWhileWorking } from '../structured-mail/structured-mail-coalesce'

/** One mailbox's submitted pointer, whose mail its agent has not read yet. */
type PointerHold = {
  processIncarnation: string
  messageIds: string[]
  /** The turn the pointer was typed into, which queues it; null when typed at rest. */
  queuedInTurn: number | null
  /** The turn the pointer itself started, once seen. */
  startedTurn: number | null
  /** A turn whose title came to rest before its hook said so. */
  endedTurn: number | null
  /** Later mail came in behind it. */
  heldMail: boolean
}

type PointerHoldDependencies = {
  getDb: () => OrchestrationDb | null
  /** When the agent's running turn began; null while it rests or nothing reports its turns. */
  getRunningTurnStart: (ptyId: string) => number | null
  resolveSubmitTarget: (ptyId: string) => { processIncarnation: string } | null
  onTerminalInput: TerminalRunFactsRegister['onInput']
}

/** While an agent works with a pointer's mail unread, that pointer's `check` reads later mail too, so
 *  no second pointer is typed (#41854). Mirrors a working chat's one waiting card. */
export class OrchestrationMailboxPointerHolds {
  private readonly ptyIdsByMailbox = new Map<string, Set<string>>()
  private readonly byPtyId = new Map<string, Map<string, PointerHold>>()

  constructor(
    private readonly deps: PointerHoldDependencies,
    private readonly redrive: (mailboxHandle: string, force: boolean) => void
  ) {
    deps.onTerminalInput((ptyId, _now, data) => {
      if (this.hasAny() && isAgentInterruptKeyPress(data)) {
        this.turnInterrupted(ptyId)
      }
    })
  }

  hasAny(): boolean {
    return this.byPtyId.size > 0
  }

  /** The agent took this pointer. Escalations and a worker's steering hold nothing back. */
  take(
    ptyId: string,
    mailboxHandle: string,
    messages: readonly { id: string; type: string }[],
    processIncarnation: string,
    queuedInTurn: number | null
  ): void {
    if (
      !foldsWhileWorking(mailboxHandle) ||
      messages.every((message) => message.type === 'escalation')
    ) {
      return
    }
    const holds = this.byPtyId.get(ptyId) ?? new Map<string, PointerHold>()
    this.byPtyId.set(ptyId, holds)
    const ptyIds = this.ptyIdsByMailbox.get(mailboxHandle) ?? new Set<string>()
    this.ptyIdsByMailbox.set(mailboxHandle, ptyIds)
    ptyIds.add(ptyId)
    holds.set(mailboxHandle, {
      processIncarnation,
      messageIds: messages.map((message) => message.id),
      queuedInTurn,
      startedTurn: null,
      endedTurn: null,
      heldMail: false
    })
  }

  /** The only types that may be typed now, or undefined when nothing holds this mailbox. */
  typesPastHold(ptyId: string, mailboxHandle: string): MessageType[] | undefined {
    const hold = this.byPtyId.get(ptyId)?.get(mailboxHandle)
    if (!hold) {
      return undefined
    }
    if (
      hold.processIncarnation !== this.deps.resolveSubmitTarget(ptyId)?.processIncarnation ||
      !this.deps.getDb()?.inbox.areUnreadMessages(mailboxHandle, hold.messageIds)
    ) {
      this.drop(ptyId, mailboxHandle)
      return undefined
    }
    if (!this.coversTurn(hold, this.deps.getRunningTurnStart(ptyId))) {
      return undefined
    }
    hold.heldMail = true
    return ['escalation']
  }

  /** The agent's title came to rest, which its hook row may report later or never. */
  titleRested(ptyId: string): void {
    const holds = this.byPtyId.get(ptyId)
    if (!holds) {
      return
    }
    const runningTurn = this.deps.getRunningTurnStart(ptyId)
    for (const [mailboxHandle, hold] of holds) {
      hold.endedTurn = runningTurn ?? hold.startedTurn ?? hold.queuedInTurn
      this.redriveHeldMail(mailboxHandle, hold)
    }
  }

  /** The agent's turn may have started or ended: mail held for a turn that is over goes now. */
  agentTurnChanged(ptyId: string): void {
    const holds = this.byPtyId.get(ptyId)
    if (!holds) {
      return
    }
    const turn = this.deps.getRunningTurnStart(ptyId)
    for (const [mailboxHandle, hold] of holds) {
      if (!this.coversTurn(hold, turn)) {
        this.redriveHeldMail(mailboxHandle, hold)
      }
    }
  }

  /** A check took mail from this mailbox: what it left unread needs a pointer of its own. */
  mailRead(mailboxHandle: string): void {
    const ptyIds = this.ptyIdsByMailbox.get(mailboxHandle)
    if (!ptyIds) {
      return
    }
    // Detach the whole batch before redelivery can install a replacement.
    const released: PointerHold[] = []
    for (const ptyId of ptyIds) {
      const hold = this.drop(ptyId, mailboxHandle)
      if (hold) {
        released.push(hold)
      }
    }
    for (const hold of released) {
      this.redriveHeldMail(mailboxHandle, hold)
    }
  }

  /** The agent exited, or Orca pressed its Stop: nothing will run the queued check. */
  forgetPty(ptyId: string): void {
    for (const mailbox of this.byPtyId.get(ptyId)?.keys() ?? []) {
      this.drop(ptyId, mailbox)
    }
  }

  /** An interrupted turn drops the check its pointer queued, and its hook may never report the end. */
  private turnInterrupted(ptyId: string): void {
    const holds = Array.from(this.byPtyId.get(ptyId) ?? [])
    this.forgetPty(ptyId)
    for (const [mailboxHandle, hold] of holds) {
      this.redriveHeldMail(mailboxHandle, hold)
    }
  }

  private redriveHeldMail(mailboxHandle: string, hold: PointerHold): void {
    if (hold.heldMail) {
      hold.heldMail = false
      this.redrive(mailboxHandle, true)
    }
  }

  private drop(ptyId: string, mailboxHandle: string): PointerHold | undefined {
    const ptyIds = this.ptyIdsByMailbox.get(mailboxHandle)
    ptyIds?.delete(ptyId)
    if (ptyIds?.size === 0) {
      this.ptyIdsByMailbox.delete(mailboxHandle)
    }
    const holds = this.byPtyId.get(ptyId)
    const hold = holds?.get(mailboxHandle)
    holds?.delete(mailboxHandle)
    if (holds?.size === 0) {
      this.byPtyId.delete(ptyId)
    }
    return hold
  }

  /** A pointer covers the turn it was typed into and the one it starts, never a later one. */
  private coversTurn(hold: PointerHold, turn: number | null): boolean {
    if (turn === null || turn === hold.endedTurn) {
      return false
    }
    if (turn === hold.queuedInTurn) {
      return true
    }
    hold.startedTurn ??= turn
    return turn === hold.startedTurn
  }
}
