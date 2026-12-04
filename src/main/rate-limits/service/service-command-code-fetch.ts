import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import {
  settleSiblingProviderFetch,
  type SettledProviderResult
} from './service-sibling-provider-result'

export type CommandCodeKeyResult = { apiKey: string | null; error: string | null }

export const EMPTY_COMMAND_CODE_KEY_RESULT: CommandCodeKeyResult = { apiKey: null, error: null }

function makeCommandCodeCredentialError(message: string): ProviderRateLimits {
  return {
    provider: 'command-code',
    session: null,
    weekly: null,
    monthly: null,
    updatedAt: Date.now(),
    error: message,
    status: 'error',
    usageMetadata: { failureKind: 'keychain-unavailable', source: 'web' }
  }
}

export function startCommandCodeUsageFetch(options: {
  keyResult: CommandCodeKeyResult
  signal: AbortSignal
}): Promise<SettledProviderResult> {
  const { keyResult, signal } = options
  return settleSiblingProviderFetch(
    keyResult.error
      ? Promise.resolve(makeCommandCodeCredentialError(keyResult.error))
      : import('../providers/command-code/command-code-usage-api').then(
          ({ fetchCommandCodeRateLimits, unconfiguredCommandCodeUsage }) =>
            signal.aborted
              ? providerDisabledUsageSnapshot('command-code')
              : keyResult.apiKey
                ? fetchCommandCodeRateLimits({ apiKey: keyResult.apiKey, signal })
                : unconfiguredCommandCodeUsage()
        )
  )
}
