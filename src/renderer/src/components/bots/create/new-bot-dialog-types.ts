import type * as React from 'react'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotAgentSetup } from '../../../../../shared/bots/settings/bot-agent-setup'
import type { BotProposal } from '../../../../../shared/bots/create/bot-proposal'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { BotOfferDialogAcceptance } from '../requests/use-bot-offer-host-choice'
import type { NewBotShareSource } from '../sharing/new-bot-from-share'

export type NewBotDialogProps = {
  open: boolean
  /** Closed with `made` once that bot is created, else dismissed. */
  onOpenChange: (open: boolean, made?: Bot) => void
  onCreated?: (bot: Bot) => void
  /** Return to the group member picker without opening Home or leaving for the templates page. */
  openHomeOnCreate?: boolean
  /** A suggested name; mount the dialog when it opens so the suggestion is fresh. */
  initialName?: string
  /** A suggested purpose, seeded into SOUL.md like a typed one. */
  initialPurpose?: string
  /** The agent and launch picked at first, when this computer has the agent. */
  initialSetup?: BotAgentSetup
  /** Optional Project id pre-selected when opening the dialog. */
  initialProjectId?: string
  /** The bot whose card asked for the initial agent: a hint under Agent says so, and says when this
   *  computer can't run it, until the owner picks one. */
  agentAskedBy?: string
  /** Made in Hand to bot: `onCreated` sends its first turn, once the workspace moved, even when its
   *  page could not open. */
  takingOver?: true
  /** A proposed bot (a template, a suggestion, a bot's card): prefills the dialog, and its purpose seeds
   *  the new bot's SOUL.md. Mount the dialog when it opens. */
  proposal?: BotProposal
  /** Where the proposal came from ("From Support triage, for your work"), in place of the description. */
  origin?: string
  /** Opened programmatically, it has no trigger to give focus back to on Cancel; this takes its place. */
  returnFocusTo?: React.RefObject<HTMLElement | null>
  /** Offers bringing a bot over from another app instead, when this is the owner's first bot. */
  onImport?: () => void
  /** Opens Bot templates in place of the plain open, so its bot goes where this one would have. */
  onTemplates?: () => void
  /** The computers it may go on; every one by default. */
  hosts?: readonly ExecutionHostId[]
  /** The proposing bot's computer, picked first. Made on another, the workspaces it named stay behind. */
  offerHostId?: ExecutionHostId
  /** Made from a reviewed link, said in place of the description: its picture first, Ask picked first,
   *  and Back returns to the review.
   *  Create writes the reviewed bot, so there is no purpose to type. */
  fromShare?: NewBotShareSource
  /** From a bot's card: the new bot is recorded against it, on whichever computer accepts it. */
  offerAcceptance?: BotOfferDialogAcceptance
}
