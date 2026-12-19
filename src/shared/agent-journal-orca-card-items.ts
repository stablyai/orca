import type { BotAgentSetup } from './bots/bot-agent-setup'
import type {
  AgentJournalAgentHandoffItem,
  AgentJournalAgentStartItem as PublicAgentStartItem
} from './agent-session/journal/agent-journal-creation-facts'
import type { AgentType } from './agent-status/contracts/agent-status-types'
import type { AutomationBotResultsTo } from './automation-bot-target'
import type { BotAutomationFacts } from './bots/bot-automation-rows'
import type { BotOwnTool } from './bot-tools'
import type { WaitEnding } from './automation-once'
import type { AutomationRunMessage } from './automations/automation-run-message'
import type { BotRequestAsker } from './bots/bot-acts-for'
import type { AgentSessionRefusalReference } from './agent-session/failures/agent-session-wire-refusals'
import type { AgentJournalBotItemNoteItem } from './bots/bot-item-note'

export type { AgentJournalAgentHandoffItem, AgentJournalBotItemNoteItem }

/** Display-only creation fact; survives removal of the orchestration Task and Dispatch. */
export type AgentJournalAgentStartItem = PublicAgentStartItem & {
  /** Read only from earlier bot builds; the worker sender now carries its agent. */
  agent?: AgentType
}

/** Target paired host where a saved automation lives, when created from a chat on another host. */
export type AgentJournalAutomationSavedHost = {
  /** Saved paired environment id on the host whose chat ran the CLI command. */
  environmentId?: string
  /** Target host's Orca installation id, so any paired desktop/web/mobile client can route to it. */
  installationId?: string
  /** Display name of the target host (e.g. `orca-ha`), for offline/unreachable messages. */
  label?: string
  /** Name of the target bot on that host, for error messages. */
  botName?: string
}

/** Display-only: this chat's agent created or edited an automation; what it saved, never its prompt. */
export type AgentJournalAutomationSavedItem = {
  kind: 'automation-saved'
  change: 'created' | 'updated'
  automation: BotAutomationFacts
  /** A bot automation's destination; absent for a project automation, whose results stay in its runs. */
  resultsTo?: AutomationBotResultsTo
  /** A bot automation's own agent for its runs; absent on the bot's. */
  agentSetup?: BotAgentSetup
  /** Present only when the automation was saved on a different paired host than this chat's host. */
  host?: AgentJournalAutomationSavedHost
}

/** Display-only: this chat's bot gave itself a tool; the card offers its sign-in and removing it. */
export type AgentJournalToolAddedItem = {
  kind: 'tool-added'
  botId: string
  /** As added; its sign-in and key are read live, so neither is stored. */
  tool: Omit<BotOwnTool, 'signIn' | 'keyMissing'>
  addedAt: number
}

/** Display-only: a wait's one run started, or it expired unrun; the wait itself is gone after. */
export type AgentJournalWaitEndedItem = {
  kind: 'wait-ended'
  automation: BotAutomationFacts
  ending: WaitEnding
}

/** Display-only: a bot automation run whose send failed, so no message took it. Kept in the chat it
 *  was meant for (else the bot's Chat) with what was going to be sent, for Send again. */
export type AgentJournalAutomationRunNotStartedItem = {
  kind: 'automation-run-not-started'
  run: AutomationRunMessage
  /** Whom the run acted for (its automation's creator), so Send again never acts for anyone else. */
  actsFor: BotRequestAsker[]
  /** The send's own error, verbatim. */
  error: string
  /** Why its chat was refused, so each reader words it from its side; older readers show `error`. */
  refusal?: AgentSessionRefusalReference
  text: string
  at: number
}

/** The card as a chat draws it: `sentAgain` once a later message in that chat carries its run. */
export type AutomationRunNotStartedRow = Omit<AgentJournalAutomationRunNotStartedItem, 'kind'> & {
  sentAgain?: true
}

/** A card Orca writes into a chat's transcript when the chat's agent does something through Orca. */
export type AgentJournalOrcaCardItem =
  | AgentJournalAgentStartItem
  | AgentJournalAgentHandoffItem
  | AgentJournalAutomationSavedItem
  | AgentJournalToolAddedItem
  | AgentJournalWaitEndedItem
  | AgentJournalAutomationRunNotStartedItem
  | AgentJournalBotItemNoteItem
