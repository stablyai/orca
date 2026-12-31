import { isHostShuttingDown } from '../../../host/host-shutdown-state'
import type { AgentMailDeps } from './agent-mail-contract'
import type { MailPointerRepointScheduler } from './notifications/mail-pointer-repoint-scheduler'
import {
  createRuntimeRestoredMailRedrive,
  type RestoredMailRedrive
} from './notifications/restored-mail-redrive'
import type { OrchestrationMailboxOwner } from './routing/mailbox-owner'
import { scanRestoredMailboxes } from './routing/restored-mailbox-scan'
import {
  chatMayHoldMailbox,
  structuredMailboxCustody
} from './routing/structured-session-mail-target'
import type { StructuredPointerTarget } from './structured-pointer/structured-mailbox-pointer-delivery'

/** Offers the mail a database held before this start: a chat's a few at a time, a terminal's by timer. */
export class RestoredMail {
  readonly redrive: RestoredMailRedrive

  constructor(
    private readonly deps: AgentMailDeps,
    private readonly parts: {
      mailboxOwner: OrchestrationMailboxOwner
      repoints: MailPointerRepointScheduler
      deliverToChat: (mailbox: string, ordinary: boolean) => Promise<void>
      deliver: (mailbox: string) => void
    }
  ) {
    const { orchestration } = deps
    this.redrive = createRuntimeRestoredMailRedrive({
      hasDb: () => orchestration.openedDb !== null,
      closedForQuit: () => orchestration.orchestrationDatabase.closedForQuit,
      resolveTarget: (mailbox) => this.chatOf(mailbox),
      deliver: parts.deliverToChat
    })
  }

  /** The chat a mailbox's mail reaches; null when someone else holds it or that can't be read now. */
  chatOf(mailbox: string): StructuredPointerTarget | null {
    const custody = structuredMailboxCustody(mailbox, this.deps.orchestration.openedDb)
    return typeof custody === 'object' ? custody : null
  }

  /** Offers every mailbox a just-opened database holds mail for. */
  scheduleAll(): void {
    const { mailboxOwner, repoints } = this.parts
    const restored = scanRestoredMailboxes(this.deps.orchestration.openedDb, mailboxOwner)
    if (!restored) {
      return
    }
    const { mailboxes, settling } = restored
    mailboxes.forEach((mailbox) => repoints.scheduleRestored(mailbox))
    this.redrive.start([...mailboxes].filter(chatMayHoldMailbox), settling)
  }

  /** The timers are for terminals: a chat's mail, or mail no store can place yet, is the redrive's. */
  repoint(mailbox: string): void {
    if (structuredMailboxCustody(mailbox, this.deps.orchestration.openedDb) === 'elsewhere') {
      this.parts.deliver(mailbox)
    }
  }

  /** A database opened before chats could be resolved offered no chat its mail, so offer it once they
   *  can. A database still closed does this as it opens. */
  redriveChats(onlyChat?: (sessionId: string | undefined) => boolean): void {
    const { openedDb: db, orchestrationDatabase } = this.deps.orchestration
    if (
      !db ||
      !orchestrationDatabase.servicesStarted ||
      orchestrationDatabase.closedForQuit ||
      isHostShuttingDown()
    ) {
      return
    }
    try {
      const settling = new Set(db.structuredMailSends.getStructuredMailSendMailboxes())
      const mailboxes = new Set([...db.inbox.getUndeliveredUnreadMailboxHandles(), ...settling])
      this.redrive.start(
        [...mailboxes].filter(
          (mailbox) =>
            // A terminal's mail and routing did not change with the chat host.
            chatMayHoldMailbox(mailbox) && (!onlyChat || onlyChat(this.chatOf(mailbox)?.sessionId))
        ),
        settling
      )
    } catch (error) {
      console.warn('[orchestration] restored chat mail was not redriven', error)
    }
  }
}
