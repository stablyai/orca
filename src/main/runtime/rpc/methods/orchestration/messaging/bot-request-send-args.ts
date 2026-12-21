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
  callerSessionId?: string
  senderRunId: string | undefined
  senderPaneKey: string | undefined
  recordMutationReceipt: ((receipt: unknown) => void) | undefined
  messageId?: string
  /** Who sent it as the card shows them, for a sender this Orca has no record of (another computer's). */
  senderSnapshot?: string
  /** Store images claimed for the receiving chat (`send --item --file`). */
  images?: readonly string[]
  /** Nudges the sender runs later instead of now. */
  held?: (() => void)[]
  /** Commits with the request's admission, before anyone is woken for it. */
  onAdmitted?: () => void
  /** Caller passed `--chat home`, targeting Home Chat explicitly. */
  explicitHome?: boolean
  /** Orca fell back to Home Chat (`--item` closed chat, `homeOnceClosed`); bypasses default routing without acting like `--chat home`. */
  homeFallback?: boolean
  /** Orca picked the addressed chat (`--item`'s, a maker comment's); the sender didn't name it. */
  chatPicked?: boolean
  /** Fall back to Home Chat at admission if the addressed chat is confirmed closed. */
  homeOnceClosed?: true
}
