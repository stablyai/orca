import { z } from 'zod'
import { reviewSnapshot } from '../../../shared/agent-conversations/blind-review-snapshot'
import {
  BLIND_REVIEW_BYTES,
  BLIND_REVIEW_INSTRUCTIONS,
  BLIND_REVIEW_TIMEOUT_MS,
  type ReviewReceipt
} from '../../../shared/rpc-contract/agent-blind-review-params'
import { cleanCloudServiceUrl } from '../../../shared/network/cloud-service-url'
import { readFetchResponseJsonWithinLimit } from '../../../shared/network/fetch-response-body'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { RuntimeClientError } from '../../runtime/connection/types'

const completionSchema = lazyZodSchema(() =>
  z.object({
    choices: z.tuple([
      z.object({
        finish_reason: z.literal('stop'),
        message: z.object({
          role: z.literal('assistant'),
          content: z.string().regex(/\S/),
          refusal: z.null().optional(),
          function_call: z.null().optional(),
          tool_calls: z.tuple([]).nullish()
        })
      })
    ])
  })
)

export function snapshot(input: string) {
  try {
    return reviewSnapshot(input)
  } catch {
    // Neither JSON parser excerpts nor validation errors may echo the handoff.
    throw new RuntimeClientError(
      'invalid_argument',
      'Pipe a JSON object with a brief and 1–64 artifacts, each with only a name and text.'
    )
  }
}

function reviewEndpoint(value: string | undefined): URL {
  const cleaned = cleanCloudServiceUrl(value, true)
  const url = cleaned && new URL(cleaned)
  if (
    !url ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol === 'http:' && url.hostname === 'localhost') ||
    !url.pathname.endsWith('/chat/completions')
  ) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Set ORCA_BLIND_REVIEW_URL to a trusted stateless HTTPS /chat/completions endpoint or an HTTP endpoint on 127.0.0.1 or [::1].'
    )
  }
  return url
}

export async function runBlindReview(options: {
  model: string
  endpoint: string | undefined
  apiKey: string | undefined
  input: string
}): Promise<ReviewReceipt> {
  const { model, apiKey } = options
  const url = reviewEndpoint(options.endpoint)
  if (!model || /[\s\p{Cc}]/u.test(model)) {
    throw new RuntimeClientError('invalid_argument', 'Specify a model ID without whitespace.')
  }
  const { content, inputSha256 } = snapshot(options.input)

  const body = JSON.stringify({
    model,
    messages: [
      { role: 'system', content: BLIND_REVIEW_INSTRUCTIONS },
      { role: 'user', content }
    ],
    tool_choice: 'none',
    store: false,
    stream: false
  })
  const signal = AbortSignal.timeout(BLIND_REVIEW_TIMEOUT_MS)
  let response: Response
  try {
    response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {})
      },
      body
    })
  } catch {
    throw new RuntimeClientError(
      'blind_review_failed',
      signal.aborted ? 'Blind review timed out.' : 'Could not reach the blind review endpoint.'
    )
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new RuntimeClientError(
      'blind_review_failed',
      `Blind review failed (HTTP ${response.status}).`
    )
  }
  try {
    const result = await readFetchResponseJsonWithinLimit<unknown>(response, BLIND_REVIEW_BYTES)
    const [choice] = completionSchema.parse(result).choices
    return { model, inputSha256, report: choice.message.content }
  } catch {
    throw new RuntimeClientError(
      'blind_review_failed',
      signal.aborted
        ? 'Blind review timed out.'
        : 'Expected one complete text report without tool calls.'
    )
  }
}
