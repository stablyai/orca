import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { usageLimitResetsAt } from '../../../shared/agent-session/failures/agent-session-usage-limit'
import type { AcpAgentError } from '../transport/acp-errors'
import type { AcpDialectNotification, AcpTurnEnding } from './acp-dialect'
import { acpReplyNoticeFailure } from './acp-reply-notice-failure'
import { isProviderBillingRefusal } from './provider-billing-refusal'
import { providerResetWaitMs } from './provider-reset-wait'
import { providerUsageLimitEnding } from './provider-usage-limit-ending'

// OMP's ACP error chunks are short single-record provider diagnostics; longer streams are replies.
const MAX_NOTICE_LENGTH = 2_048

const OMP_RATE_LIMIT_CHUNK_LEAD =
  /^(?:429\b|You have hit your ChatGPT usage limit\b|ChatGPT rate limit exceeded\b)/
const OMP_USAGE_LIMIT_SIGNAL =
  /\b(?:usage limit|usage_limit_reached|rate_limit_exceeded|rate limit exceeded|quota (?:exceeded|reached|has been exhausted)|too many requests|RESOURCE_EXHAUSTED)\b/i
const WEEKLY_LIMIT = /\bweekly\b/i
// OMP's appendRetryAfterHint only ever adds this hint at the end of the provider's words.
const RETRY_AFTER_TRAILER = /\s+retry-after-ms=(\d+(?:\.\d+)?)$/i
// OMP labels harness errors (disk, tools) "Agent run failed"; only provider failures can be limits.
const PROVIDER_FAILURE_WORDS = /\bProvider request failed: ([\s\S]+)/

const ompRetryEndSchema = lazyZodSchema(() =>
  z.looseObject({
    success: z.literal(false),
    finalError: z.string().min(1)
  })
)

type OmpFailure = Pick<
  AcpTurnEnding,
  'stopReason' | 'usageLimit' | 'failureDetail' | 'failureFrame'
>

function parseOmpUsageLimitReset(
  words: string,
  retryAfterMs: number,
  at: number
): number | undefined {
  const wait = retryAfterMs > 0 ? retryAfterMs : providerResetWaitMs(words)
  return wait ? usageLimitResetsAt(Math.ceil(at + wait), at) : undefined
}

/** OMP's provider words as a failure: a billing refusal as an error, a resetting limit as
 *  rate_limit; undefined for words that name neither. */
function ompProviderFailure(text: string, at: number): OmpFailure | undefined {
  if (text.length > MAX_NOTICE_LENGTH) {
    return undefined
  }
  const words = text.trim()
  const trailer = RETRY_AFTER_TRAILER.exec(words)
  const failureWords: Pick<OmpFailure, 'failureDetail' | 'failureFrame'> = trailer
    ? { failureDetail: words.slice(0, trailer.index), failureFrame: words }
    : { failureDetail: words }
  if (isProviderBillingRefusal(words)) {
    return { stopReason: 'error', ...failureWords }
  }
  return OMP_USAGE_LIMIT_SIGNAL.test(words)
    ? {
        ...providerUsageLimitEnding(
          WEEKLY_LIMIT.test(words),
          parseOmpUsageLimitReset(words, Number(trailer?.[1]), at)
        ),
        ...failureWords
      }
    : undefined
}

function ompReplyChunkFailure(text: string, at: number): OmpFailure | undefined {
  const line = text.trim()
  return OMP_RATE_LIMIT_CHUNK_LEAD.test(line) && !line.includes('\n')
    ? ompProviderFailure(line, at)
    : undefined
}

export function ompFailureNotification(
  method: string,
  params: unknown,
  at: number
): AcpDialectNotification | undefined {
  if (method === '_omp/retry/end') {
    const retryEnd = ompRetryEndSchema.safeParse(params).data
    const failure = retryEnd ? ompProviderFailure(retryEnd.finalError, at) : undefined
    return failure ? { disposition: 'map', failure } : undefined
  }
  const notice = { test: (text: string) => ompReplyChunkFailure(text, at) !== undefined }
  // OMP rejects the prompt after a provider error, so a reply that ends with end_turn is model text.
  return acpReplyNoticeFailure(
    method,
    params,
    notice,
    {},
    (line) => ompReplyChunkFailure(line, at),
    { provisional: true, commitOnlyOnFailure: true }
  )
}

// OMP 19.5.1+ appends the provider's words to the -32603 message; older OMP sends only the status,
// and its 429s include billing refusals, so the limit itself arrives in the reply chunk.
export function ompPromptFailure(
  error: AcpAgentError,
  at: number
): Pick<AcpTurnEnding, 'stopReason' | 'usageLimit'> | undefined {
  const providerWords = PROVIDER_FAILURE_WORDS.exec(error.message)?.[1]
  const failure = providerWords === undefined ? undefined : ompProviderFailure(providerWords, at)
  return failure?.stopReason === 'rate_limit'
    ? {
        stopReason: 'rate_limit',
        ...(failure.usageLimit ? { usageLimit: failure.usageLimit } : {})
      }
    : undefined
}
