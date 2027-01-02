import {
  agentSessionFailureFact,
  type AgentSessionFailureFact
} from '#shared/agent-session/failures/agent-session-failure'
import type { JsonlRpcRecord } from '../../../jsonl-rpc/peer'
import { piStoredCredentialProviders } from '../../pi-stored-credential-providers'
import type { PiRpcMessage } from '../rpc-protocol'
import { isPiProviderUnauthorized, piRpcFailureFact } from './rpc-provider-failure'

function validTimestamp(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

/** A failed Pi reply; `checked` resolves to its failure once the 401's credential source is known. */
export function piAssistantFailure(
  error: string,
  provider: string | undefined,
  accountDir: string | undefined,
  relativeFrom?: number | null,
  failedModel?: string
): { failure: AgentSessionFailureFact; checked?: Promise<AgentSessionFailureFact> } {
  function classify(externalCredential: boolean) {
    const fact = piRpcFailureFact(error, 'providerResponseFailed', externalCredential, relativeFrom)
    return failedModel ? agentSessionFailureFact(fact.kind, { ...fact, failedModel }) : fact
  }
  const failure = classify(false)
  if (!provider || !accountDir || !isPiProviderUnauthorized(error)) {
    return { failure }
  }
  const checked = piStoredCredentialProviders(accountDir).then((providers) =>
    providers.includes(provider) ? failure : classify(true)
  )
  return { failure, checked }
}

/** Active turn failure state, pairing retry endings with the failing assistant's timestamp and credential source. */
export class PiRpcTurnFailure {
  current?: AgentSessionFailureFact
  pending?: Promise<void>
  private occurredAt?: number
  private errorMessage?: string
  private provider?: string
  private accountDir?: string

  private assign(failed: ReturnType<typeof piAssistantFailure> | undefined): void {
    this.current = failed?.failure
    this.pending = failed?.checked?.then((fact) => {
      if (this.current === failed.failure) {
        this.current = fact
      }
    })
  }

  set(failure: AgentSessionFailureFact | undefined): void {
    this.clear()
    this.current = failure
  }

  clear(): void {
    this.current = undefined
    this.pending = undefined
    this.clearTimestamp()
  }

  clearTimestamp(): void {
    this.occurredAt = undefined
    this.errorMessage = undefined
    this.provider = undefined
    this.accountDir = undefined
  }

  fromAssistant(
    { stopReason, errorMessage, provider, model, timestamp }: PiRpcMessage,
    accountDir: string | undefined,
    replaying: boolean
  ): void {
    const occurredAt = validTimestamp(timestamp)
    const relativeFrom = replaying ? (occurredAt ?? null) : undefined
    const message = stopReason === 'error' ? errorMessage || 'Pi request failed' : undefined
    const failedModel =
      message && provider && !provider.includes('/') && typeof model === 'string'
        ? `${provider}/${model}`
        : undefined
    const failed = message
      ? piAssistantFailure(message, provider, accountDir, relativeFrom, failedModel)
      : undefined
    this.occurredAt = message ? occurredAt : undefined
    this.errorMessage = message
    this.provider = message ? provider : undefined
    this.accountDir = message ? accountDir : undefined
    this.assign(failed)
  }

  fromRetryEnd(frame: JsonlRpcRecord, replaying: boolean): void {
    if (frame.success === true) {
      this.clear()
      return
    }
    const relativeFrom = replaying
      ? (validTimestamp(frame.timestamp) ?? this.occurredAt ?? null)
      : undefined
    const { errorMessage, provider, accountDir } = this
    this.clearTimestamp()
    if (typeof frame.finalError === 'string' && frame.finalError) {
      if (this.pending && frame.finalError === errorMessage) {
        return
      }
      // A different retry error has no model evidence of its own.
      const failedModel = frame.finalError === errorMessage ? this.current?.failedModel : undefined
      this.assign(
        piAssistantFailure(frame.finalError, provider, accountDir, relativeFrom, failedModel)
      )
      return
    }
    this.current ??= piRpcFailureFact('Pi auto-retry failed', 'providerResponseFailed')
  }
}
