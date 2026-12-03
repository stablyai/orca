import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { readFetchResponseJsonWithinLimit } from '../../shared/network/fetch-response-body'
import { cancelUnreadResponseBody } from '../lib/unread-response-body'
import { getMainHttpClient } from '../network/http-client'
import {
  MAX_SOURCE_CONTROL_AGENT_OUTPUT_BYTES,
  SOURCE_CONTROL_GENERATION_TIMEOUT_MS
} from '../text-generation/execution/source-control-generation-limits'

const GEMINI_TEXT_API_ORIGIN = 'https://generativelanguage.googleapis.com'

const modelResponse = lazyZodSchema(() =>
  z.object({ name: z.string(), supportedGenerationMethods: z.array(z.string()) })
)
const textResponse = lazyZodSchema(() =>
  z.object({
    candidates: z.tuple([
      z.object({
        finishReason: z.literal('STOP'),
        content: z.object({
          parts: z.array(z.object({ text: z.string(), thought: z.boolean().optional() }))
        })
      })
    ])
  })
)

export async function generateAntigravityApiText(input: {
  apiKey: string
  model: string
  prompt: string
  signal?: AbortSignal
}): Promise<string | null> {
  const signal = AbortSignal.any([
    AbortSignal.timeout(SOURCE_CONTROL_GENERATION_TIMEOUT_MS),
    ...(input.signal ? [input.signal] : [])
  ])
  signal.throwIfAborted()
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(input.model)) {
    return null
  }
  const name = `models/${input.model}`
  const url = `${GEMINI_TEXT_API_ORIGIN}/v1beta/${name}`
  const request = async (url: string, body?: unknown): Promise<unknown> => {
    signal.throwIfAborted()
    const response = await getMainHttpClient().fetch(url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'x-goog-api-key': input.apiKey, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'error',
      signal
    })
    if (!response.ok) {
      await cancelUnreadResponseBody(response)
      return null
    }
    return readFetchResponseJsonWithinLimit(response, MAX_SOURCE_CONTROL_AGENT_OUTPUT_BYTES)
  }
  const model = modelResponse.safeParse(await request(url))
  if (
    !model.success ||
    model.data.name !== name ||
    !model.data.supportedGenerationMethods.includes('generateContent')
  ) {
    return null
  }
  const response = textResponse.safeParse(
    await request(`${url}:generateContent`, {
      contents: [{ role: 'user', parts: [{ text: input.prompt }] }]
    })
  )
  signal.throwIfAborted()
  return response.success
    ? response.data.candidates[0].content.parts
        .filter((part) => !part.thought)
        .map((part) => part.text)
        .join('')
        .trim() || null
    : null
}
