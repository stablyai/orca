// What a bot request's admission is given: the mail, who sends it and for whom, and where it lands.
import type { z } from 'zod'
import type { PairedSender } from '../../../../../../shared/orchestration/mailbox/paired-sender-name'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { RunRow } from '../../../../orchestration/db/orchestration-records'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { ActingMail, ActingSender, ReceivingBot } from './bot-recipient'
import type { SendParams } from './send-params'

export type SendParamsInput = Pick<
  z.infer<typeof SendParams>,
  'subject' | 'body' | 'type' | 'priority' | 'threadId' | 'item'
>

export type SendToBotMail = ActingMail & {
  params: SendParamsInput
  from: string
  to: string
  routing: { run: RunRow | undefined }
  /** `--chat new`: the request opens a new chat on the receiving bot. */
  newChat?: boolean
  /** Chosen by the sender (an item made for another bot), so it can find the mail it sent. */
  messageId?: string
  /** The recipient isn't woken until the caller runs `nudge`: an item it names is made first. */
  holdNudge?: boolean
} & Pick<
    SendBotRequestArgs,
    | 'senderSnapshot'
    | 'pairedSender'
    | 'images'
    | 'beforeAdmission'
    | 'onAdmitted'
    | 'chatPicked'
    | 'homeOnceClosed'
  >

export type SendBotRequestArgs = ActingMail & {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  params: SendParamsInput
  from: string
  to: string
  receiving: ReceivingBot
  acting: ActingSender
  senderRunId: string | undefined
  senderPaneKey: string | undefined
  recordMutationReceipt: ((receipt: unknown) => void) | undefined
  messageId?: string
  /** Who sent it as the card shows them, for a sender this Orca has no record of (another computer's). */
  senderSnapshot?: string
  /** Its sender is an agent on a computer paired with this one, either side of the pairing. */
  pairedSender?: PairedSender
  /** Store images claimed for the receiving chat (`send --item --file`). */
  images?: readonly string[]
  /** Nudges the sender runs later instead of now. */
  held?: (() => void)[]
  /** Returns the prior message ID to skip a send, inside the write before its mail is inserted. */
  beforeAdmission?: () => string | undefined
  /** Commits with the request's admission, before anyone is woken for it. */
  onAdmitted?: () => void
  /** Orca picked the addressed chat (`--item`'s, a maker comment's); the sender didn't name it. */
  chatPicked?: boolean
  /** Fall back to Home Chat at admission if the addressed chat is confirmed closed. */
  homeOnceClosed?: true
}
