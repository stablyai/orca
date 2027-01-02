import { spellProviderTimelineKey } from '../../native-chat/agent-session-timeline/provider-timeline-identity'
import type { AcpHostedSessionDialect } from '../acp-dialects/acp-hosted-session-dialect'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'

/** Orca's own notice that opens a turn for work the agent has shown nothing of yet. */
export const ACP_SILENT_TURN_METHOD = '_orca/silent_turn'
const ASK_TIMEOUT_MS = 10_000
const POLL_MS = 1_000

/** How many answers in a row must say nothing streams before no turn is shown for it. */
const ANSWERS_TO_GIVE_UP = 2

/** An agent can report idle with its next turn already running and printing nothing. Shows that
 *  turn, so Stop reaches it, until the agent reports its end or no longer streams. */
export async function followAcpSilentTurn(
  session: Pick<AcpStructuredSession, 'connection' | 'lane' | 'turns'>,
  streaming: NonNullable<AcpHostedSessionDialect['silentTurnRunning']>
): Promise<void> {
  const { connection, lane } = session
  const reports = lane.agentTurn.reports
  let turn: string | null = null
  let quiet = 0
  const ownsTurn = (): boolean =>
    lane.openTurnId === turn ||
    (turn !== null && lane.openTurnId === null && lane.backpressure.isBackpressured)
  while (quiet < ANSWERS_TO_GIVE_UP) {
    // The idle report can arrive before the answer to the prompt it ends. Wait for that prompt
    // to settle instead of sleeping a full poll: its end is the moment the next turn may show.
    if (turn === null && session.turns.running) {
      const prior = lane.openTurnId
      await session.turns.whenIdle(undefined, 'prompt')
      // The prompt's turn end can still await journal admission after the flight settles.
      if (prior !== null && lane.openTurnId === prior && lane.agentTurn.reports === reports) {
        await lane.whenTurnLeaves(prior)
      }
      if (lane.agentTurn.reports !== reports || lane.openTurnId !== turn) {
        return
      }
      continue
    }
    if (turn !== null || !session.turns.running) {
      const running = await streaming(
        (method, params) => connection.requestExtension(method, params, ASK_TIMEOUT_MS),
        lane.translator.providerSessionId
      ).catch(() => undefined)
      // A Stop, a send or a later end takes over from here.
      if (lane.agentTurn.reports !== reports || !ownsTurn()) {
        return
      }
      if (running) {
        quiet = 0
        if (turn !== null) {
          lane.agentTurn.restart()
        } else if (!session.turns.running) {
          const events = lane.translator.notification(ACP_SILENT_TURN_METHOD, {}, Date.now())
          const opened = events.find((event) => event.type === 'turn.open')?.turn
          if (opened === undefined) {
            return
          }
          turn = spellProviderTimelineKey(lane.translator.providerSessionId, {
            source: 'provider',
            value: opened
          })
          lane.apply(events)
          if (!ownsTurn()) {
            return
          }
        }
      } else if (turn === null) {
        quiet += 1
      } else {
        // Unanswered, a shown turn ends by the quiet period.
        if (running === false) {
          lane.agentTurn.endUnasked()
        }
        return
      }
    }
    await new Promise<void>((resolve) => setTimeout(resolve, POLL_MS).unref())
    if (lane.agentTurn.reports !== reports) {
      return
    }
  }
}
