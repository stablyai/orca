// The account a bot's owner chose for its chats and their workers, held against every start and send.
import {
  agentSessionAccountHomesEqual,
  type AgentSessionAccountHome
} from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { BotAccountError } from '../../../bots/accounts/bot-account-error'
import type { TargetAccount } from '../../../runtime/agent-session/launch/structured-agent-account-route'
import type { AgentSessionLaunchAccountProof } from '../../../runtime/agent-session/ownership/agent-session-owner-proof'
import {
  AgentSessionPreSpawnError,
  isLaunchAccountFenced
} from '../providers/structured-agent-session-adapter-errors'

/** The parts of a record, or of a chat about to be created, that decide whose account it runs on. */
export type ChosenAccountSession = Pick<AgentSessionRecord, 'sessionId' | 'provider'> & {
  location: Pick<AgentSessionRecord['location'], 'workspaceId' | 'wslDistro'>
}

export type ChosenSessionAccount = {
  accountId: string
  /** `never`: the chat keeps the account it was created on, so another choice needs a new chat. */
  moves: 'next-start' | 'never'
  home: AgentSessionAccountHome
  /** Still the owner's choice. */
  current: () => boolean
}

export type ChosenSessionAccounts = {
  /** Whether a choice decides this session's account, usable or not; true when Orca can't tell. */
  pins: (session: ChosenAccountSession) => boolean
  /** Whether its bot has any account choice, for this agent or another; true when Orca can't tell. */
  hasAnyChoice: (session: ChosenAccountSession) => boolean
  /** Null when the session follows the computer. Throws when its choice can't be kept. */
  resolve: (session: ChosenAccountSession) => Promise<ChosenSessionAccount | null>
}

const START_NEW_CHAT =
  'This chat was started on another account than the one now chosen for its bot. Start a new chat to use the chosen account.'

/** What a start must launch on; null when no choice decides it. Nothing has spawned when it throws. */
export async function chosenAccountStart(
  accounts: ChosenSessionAccounts | undefined,
  record: AgentSessionRecord,
  requested: TargetAccount | undefined,
  // Passed in: the journal workers load this module and must not load the relays.
  keptAgentRunning: () => boolean
): Promise<{ target?: TargetAccount; keptOn?: AgentSessionAccountHome } | null> {
  try {
    const chosen = await accounts?.resolve(record)
    if (!chosen) {
      return null
    }
    if (requested && requested.accountId !== chosen.accountId) {
      throw new BotAccountError(
        "This chat runs on the account chosen for its bot, so it can't move to another one."
      )
    }
    // A kept agent is already running; its next message is held to the choice before it goes out.
    if (keptAgentRunning()) {
      return { keptOn: chosen.home }
    }
    if (chosen.moves === 'next-start') {
      return { target: requested ?? { accountId: chosen.accountId, current: chosen.current } }
    }
    if (!agentSessionAccountHomesEqual(record.accountHome, chosen.home)) {
      throw new BotAccountError(START_NEW_CHAT)
    }
    return {}
  } catch (error) {
    throw new AgentSessionPreSpawnError(error, { reason: 'launchPreparationFailed' })
  }
}

/** Throws when the kept agent ended before it was reattached: its replacement took no chosen account. */
export function assertKeptAgentAccount(
  chosen: { keptOn?: AgentSessionAccountHome } | null,
  launched: AgentSessionLaunchAccountProof,
  record: AgentSessionRecord
): void {
  if (
    chosen?.keptOn &&
    launched.kind === 'fresh' &&
    !agentSessionAccountHomesEqual(launched.accountHome ?? record.accountHome, chosen.keptOn)
  ) {
    throw new Error('agent_session_ownership_unknown')
  }
}

/** A launch refused over its account, in words the bot's owner can act on. */
export function chosenAccountLaunchError(error: unknown): unknown {
  return isLaunchAccountFenced(error)
    ? new AgentSessionPreSpawnError(
        new BotAccountError(
          "The agent couldn't start on the account chosen for this bot. Check that it is signed in under Settings → Accounts, and that no API key is set for the agent."
        ),
        { reason: 'launchPreparationFailed' }
      )
    : error
}

/** That refusal as a message's or command's own outcome. */
export function wrongAccountRejection(detail: string) {
  return {
    state: 'rejected' as const,
    ...agentSessionFailureWords(
      agentSessionFailureFact('launchPreparationFailed', {
        detail: providerDiagnostic(detail, 'person'),
        neverReachedAgent: true
      }),
      { surface: 'rejection' }
    )
  }
}

/** Why a running agent must not take this chat's next message; null when it is on the right account. */
export async function chosenAccountInputRefusal(
  accounts: ChosenSessionAccounts | undefined,
  record: AgentSessionRecord | null,
  runningOn: AgentSessionAccountHome | undefined
): Promise<string | null> {
  if (!record || !accounts) {
    return null
  }
  try {
    const chosen = await accounts.resolve(record)
    if (
      !chosen ||
      (chosen.current() &&
        agentSessionAccountHomesEqual(runningOn ?? record.accountHome, chosen.home))
    ) {
      return null
    }
    return chosen.moves === 'never'
      ? START_NEW_CHAT
      : 'The account chosen for this bot changed while its agent was working. Send the message again once it is done.'
  } catch (error) {
    return error instanceof BotAccountError
      ? error.message
      : "Orca can't confirm which account this bot runs on."
  }
}
