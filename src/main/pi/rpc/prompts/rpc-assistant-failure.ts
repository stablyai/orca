import type { AgentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { JsonlRpcRecord } from '../../../jsonl-rpc/peer'
import { piStoredCredentialProviders } from '../../pi-stored-credential-providers'
import type { PiRpcMessage } from '../rpc-protocol'
import { piRpcRetryFailure } from '../rpc-retry-activity'
import { isPiProviderUnauthorized, piRpcFailureFact } from './rpc-provider-failure'

function validTimestamp(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

/** A failed Pi reply; `checked` resolves to its failure once the 401's credential source is known. */
export function piAssistantFailure(
  error: string,
  provider: string | undefined,
  accountDir: string | undefined,
  relativeFrom?: number | null
): { failure: AgentSessionFailureFact; checked?: Promise<AgentSessionFailureFact> } {
  const failure = piRpcFailureFact(error, 'providerResponseFailed', false, relativeFrom)
  if (!provider || !accountDir || !isPiProviderUnauthorized(error)) {
    return { failure }
  }
  const checked = piStoredCredentialProviders(accountDir).then((providers) =>
    providers.includes(provider)
      ? failure
      : piRpcFailureFact(error, 'providerResponseFailed', true, relativeFrom)
  )
  return { failure, checked }
}

/** Active turn failure state, pairing replayed retry endings with the failing assistant timestamp. */
export class PiRpcTurnFailure {
  current?: AgentSessionFailureFact
  pending?: Promise<void>
  private occurredAt?: number

  set(failure: AgentSessionFailureFact | undefined): void {
    this.current = failure
    this.occurredAt = undefined
    this.pending = undefined
  }

  clear(): void {
    this.current = undefined
    this.occurredAt = undefined
    this.pending = undefined
  }

  clearTimestamp(): void {
    this.occurredAt = undefined
  }

  fromAssistant(
    { stopReason, errorMessage, provider, timestamp }: PiRpcMessage,
    accountDir: string | undefined,
    replaying: boolean
  ): void {
    const occurredAt = validTimestamp(timestamp)
    const relativeFrom = replaying ? (occurredAt ?? null) : undefined
    const failed =
      stopReason === 'error'
        ? piAssistantFailure(
            errorMessage || 'Pi request failed',
            provider,
            accountDir,
            relativeFrom
          )
        : undefined
    this.current = failed?.failure
    this.occurredAt = stopReason === 'error' ? occurredAt : undefined
    this.pending = failed?.checked?.then((fact) => {
      if (this.current === failed.failure) {
        this.current = fact
      }
    })
  }

  fromRetryEnd(frame: JsonlRpcRecord, replaying: boolean): void {
    const relativeFrom = replaying
      ? (validTimestamp(frame.timestamp) ?? this.occurredAt ?? null)
      : undefined
    this.occurredAt = undefined
    if (frame.success === true || (typeof frame.finalError === 'string' && frame.finalError)) {
      this.pending = undefined
    }
    this.current = piRpcRetryFailure(frame, this.current, relativeFrom)
  }
}
