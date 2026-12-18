import { z } from 'zod'
import { cleanCloudServiceUrl } from '../network/cloud-service-url'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import {
  BLIND_REVIEW_INSTRUCTIONS,
  type NativeReview
} from '../rpc-contract/agent-blind-review-params'

export const completionSchema = lazyZodSchema(() =>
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

export function reviewServiceUrl(value: string | undefined): URL | null {
  const cleaned = cleanCloudServiceUrl(value, true)
  const url = cleaned && new URL(cleaned)
  if (
    !url ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol === 'http:' && url.hostname === 'localhost')
  ) {
    return null
  }
  return url
}

export function reviewCompletionBody(
  model: string,
  content: string,
  effort?: NativeReview['effort']
) {
  return {
    ...(effort ? { reasoning_effort: effort } : {}),
    model,
    messages: [
      { role: 'system', content: BLIND_REVIEW_INSTRUCTIONS },
      { role: 'user', content }
    ],
    tool_choice: 'none',
    store: false,
    stream: false
  }
}
