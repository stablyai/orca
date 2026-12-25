// What a bot request's admission is given: the mail, who sends it and for whom, and where it lands.
import type { z } from 'zod'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { ActingMail, ActingSender, ReceivingBot } from './bot-recipient'
import type { SendParams } from './send-params'

export type SendParamsInput = Pick<
  z.infer<typeof SendParams>,
  'subject' | 'body' | 'type' | 'priority' | 'threadId' | 'item'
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
  /** `item add --for --from-item`: the request the named item was made for, which this one joins. */
  fromItemKey?: string
  /** Who sent it as the card shows them, for a sender this Orca has no record of (another computer's). */
  senderSnapshot?: string
  /** Store images claimed for the receiving chat (`send --item --file`). */
  images?: readonly string[]
  /** Nudges the sender runs later instead of now. */
  held?: (() => void)[]
  /** Commits with the request's admission, before anyone is woken for it. */
  onAdmitted?: () => void
  /** Orca picked the addressed chat (`--item`'s, a maker comment's); the sender didn't name it. */
  chatPicked?: boolean
  /** Fall back to Home Chat at admission if the addressed chat is confirmed closed. */
  homeOnceClosed?: true
}

/** What a caller of `sendToBot` may set on the admission directly. */
export type SendBotExtras = Pick<
  SendBotRequestArgs,
  | 'senderSnapshot'
  | 'pairedSender'
  | 'images'
  | 'onAdmitted'
  | 'chatPicked'
  | 'homeOnceClosed'
  | 'fromItemKey'
>
