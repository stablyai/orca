// Split from bot-run-results.ts to keep both modules under the repository's 300-line ratchet.
import type { AgentMessageSource } from '../../shared/agent-session/journal/agent-session-message-source'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import { ANSWERED_TOGETHER_NOTICE } from '../../shared/automations/history/automation-run-answered-together'
import {
  hostNotSignedIn,
  serverSignInSteps,
  type OrcaSignInServer
} from '../../shared/bots/host-orca-sign-in'
import type { BotRunUnavailable } from './bot-run-turn-watch'

/** The run's conversation as the Chat shows the sender of its result. */
export function runSender(sessionId: string, name: string): AgentMessageSource {
  return {
    kind: 'agent',
    senders: isOrcaSessionId(sessionId)
      ? [
          {
            party: {
              address: formatOrcaSessionAddress(sessionId),
              terminalHandle: null,
              orcaSessionId: sessionId
            },
            name
          }
        ]
      : [],
    orchestration: null
  }
}

export const COPY = {
  failed: (outcome: string) => `The bot's turn ended without finishing (${outcome}).`,
  chatResult: (automation: string, message: string) => `Result of "${automation}":\n\n${message}`,
  cloudOff: "Orca Cloud isn't connected, so the result wasn't posted.",
  signedOut: (place: string, server: OrcaSignInServer, botName: string) => {
    const steps = serverSignInSteps(server, botName, 'owner')
    return steps
      ? `Not posted to ${place}. ${hostNotSignedIn(server)}. ${steps}`
      : `Not posted to ${place}: this computer isn't signed in to Orca Cloud.`
  },
  postFailed: "The result couldn't be posted.",
  chatFailed: "The result couldn't be sent to the bot's Chat.",
  notInThread:
    "Orca Cloud didn't link this event to a thread, so the result stayed in this run's conversation.",
  unavailable: {
    removed:
      "This run's message was removed from the Chat before it was sent, so no result was sent.",
    edited: "This run's message was edited in the Chat before it was sent, so no result was sent.",
    shared: ANSWERED_TOGETHER_NOTICE,
    unattributed:
      "Orca couldn't tell which reply in the Chat was this run's, so no result was sent.",
    unread: "Orca couldn't read how this run's turn ended, so no result was sent."
  } satisfies Record<BotRunUnavailable, string>
}
