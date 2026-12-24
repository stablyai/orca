import { ACP_PROMPT_TURN_PREFIX } from '../timeline/acp-prompt-turns'
import { AcpRequestTimeoutError, AcpRpcError } from '../transport/acp-errors'
import type { AcpStructuredTurnsDeps } from './acp-turn-dispatch-contract'

/** A billing answer may enrich this prompt without delaying its outcome or the journal. */
export function trackAcpPromptUsageLimit(
  { lane, dialect, connection, now }: AcpStructuredTurnsDeps,
  turn: string
): void {
  const read = dialect?.usageLimitReset
  if (!read || dialect.promptSteers) {
    return
  }
  const { failures } = lane.translator
  if (!turn.startsWith(ACP_PROMPT_TURN_PREFIX) || connection.kept?.agentExited) {
    failures.quotaRequest = undefined
    return
  }
  const request = {
    turn,
    stopped: false,
    lookup: () => {
      void read(connection, now()).then(
        (limit) => {
          if (limit && failures.quotaRequest === request && !request.stopped) {
            lane.apply(failures.confirmReset(turn, limit))
          }
        },
        (error: unknown) => {
          lane.logger.warn('ACP usage limit reset unavailable', {
            scope: 'acp-usage-limit',
            reason:
              error instanceof AcpRpcError
                ? error.code
                : error instanceof AcpRequestTimeoutError
                  ? 'timeout'
                  : 'lookup failed'
          })
        }
      )
    }
  }
  failures.quotaRequest = request
}
