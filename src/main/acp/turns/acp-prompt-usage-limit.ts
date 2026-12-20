import type { PromptResponse } from '../generated/acp-protocol.generated'
import { AcpAgentError, AcpRequestTimeoutError, AcpRpcError } from '../transport/acp-errors'
import { acpPromptFailureEnding } from './acp-prompt-failure'
import type { AcpStructuredTurnsDeps } from './acp-turn-dispatch-contract'

type PromptHandlers = {
  onResult: (result: PromptResponse) => void
  onError: (error: unknown) => void
}

/** Only the matching prompt joins its billing read. Notifications and journal writes keep flowing. */
export function withAcpPromptUsageLimit(
  { lane, dialect, connection, now }: AcpStructuredTurnsDeps,
  turn: string,
  handlers: PromptHandlers
): PromptHandlers {
  if (!dialect?.usageLimitReset || dialect.promptSteers) {
    return handlers
  }
  const read = dialect.usageLimitReset
  const prompt = lane.translator.prompts.current
  if (prompt?.turn !== turn || prompt.compaction) {
    return handlers
  }
  const { failures } = lane.translator
  let reading: Promise<void> | undefined
  const lookup = (): void => {
    if (reading || prompt.stopped || connection.kept?.agentExited) {
      return
    }
    reading = read(connection, now())
      .catch((error: unknown) => {
        lane.logger.warn('ACP usage limit reset unavailable', {
          scope: 'acp-usage-limit',
          reason:
            error instanceof AcpRpcError
              ? error.code
              : error instanceof AcpRequestTimeoutError
                ? 'timeout'
                : 'lookup failed'
        })
        return undefined
      })
      .then((usageLimit) => {
        if (
          usageLimit &&
          failures.quotaRequest?.prompt === prompt &&
          !prompt.stopped &&
          failures.needsReset(turn)
        ) {
          lane.apply(failures.row(turn, { stopReason: 'rate_limit', usageLimit }))
        }
      })
  }
  failures.quotaRequest = { prompt, lookup }
  const settle = (finish: () => void): void => {
    const done = () => {
      // The reply can refine a turn already closed by a notice, then start the next prompt.
      try {
        finish()
      } finally {
        if (failures.quotaRequest?.prompt === prompt) {
          failures.quotaRequest = undefined
        }
      }
    }
    if (reading && !prompt.stopped && failures.needsReset(turn)) {
      void reading.then(done)
    } else {
      done()
    }
  }
  return {
    onResult: (result) => settle(() => handlers.onResult(result)),
    onError: (error) => {
      if (prompt.opened && !prompt.stopped && error instanceof AcpAgentError) {
        const failed = acpPromptFailureEnding(dialect, error, now())
        if (failed.usageLimit) {
          prompt.reportedFailure = failed.stopReason
          lane.apply(failures.row(turn, failed))
        }
      }
      settle(() => handlers.onError(error))
    }
  }
}
