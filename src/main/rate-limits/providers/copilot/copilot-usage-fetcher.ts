import type {
  ProviderRateLimits,
  UsageRateLimitFailureKind
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ProcessResult, ProcessSpec } from '@orca/process-host/process-spec'
import type { ResolveCommandOptions } from '../../../ipc/command-path/command-path-resolver'
import { copilotUnconfirmedUsage } from '../../../../shared/agent-usage/rate-limits/copilot-unconfirmed'
import { classifyThrownUsageRequestError } from '../usage-request-failure-kind'
import { readCopilotCliUser, type CopilotCliUserRead } from './copilot-cli-user-cache'

export type FetchCopilotRateLimitsOptions = {
  signal?: AbortSignal
  /** Accepted so existing callers compile. This fetch does not launch gh. */
  runCommand?: (spec: ProcessSpec, outputCapture?: 'head' | 'tail') => Promise<ProcessResult>
  /** Accepted so existing callers compile. This fetch does not resolve gh. */
  resolveCommand?: (command: string, options?: ResolveCommandOptions) => Promise<string | null>
  resolveEnvironment?: () => Promise<NodeJS.ProcessEnv>
  resolveCwd?: () => string
  platform?: NodeJS.Platform
  now?: () => number
  readUser?: () => Promise<CopilotCliUserRead | null>
}

function cancelled(updatedAt: number): ProviderRateLimits {
  return {
    provider: 'copilot',
    session: null,
    weekly: null,
    updatedAt,
    error: 'Copilot usage refresh was cancelled.',
    status: 'error',
    usageMetadata: {
      source: 'cli',
      attemptedSources: ['cli'],
      failureKind: 'usage-unavailable',
      copilotUnconfirmed: true
    }
  }
}

function failedRead(updatedAt: number, failureKind: UsageRateLimitFailureKind): ProviderRateLimits {
  return {
    ...copilotUnconfirmedUsage(updatedAt),
    status: 'error',
    error: 'Copilot usage request failed',
    usageMetadata: {
      source: 'cli',
      attemptedSources: ['cli'],
      failureKind,
      copilotUnconfirmed: true
    }
  }
}

/**
 * The Copilot account is unconfirmed, so this fetch does not open config.json and does not
 * publish a cache or gh allowance. Cancellation still wins over a reader that returns an AIC hit.
 */
export async function fetchCopilotRateLimits(
  options: FetchCopilotRateLimitsOptions = {}
): Promise<ProviderRateLimits> {
  const now = options.now ?? Date.now
  try {
    if (options.signal?.aborted) {
      return cancelled(now())
    }
    // The read can outlast the caller. Its payload is not this account's remaining credits.
    await (options.readUser ?? readCopilotCliUser)()
    if (options.signal?.aborted) {
      return cancelled(now())
    }
    return copilotUnconfirmedUsage(now())
  } catch (error) {
    if (options.signal?.aborted) {
      return cancelled(now())
    }
    return failedRead(now(), classifyThrownUsageRequestError(error))
  }
}
