import { z } from 'zod'
import {
  completionSchema,
  reviewCompletionBody,
  reviewServiceUrl
} from '../../../../shared/agent-conversations/blind-review-completion'
import { readFetchResponseJsonWithinLimit } from '../../../../shared/network/fetch-response-body'
import {
  BLIND_REVIEW_BYTES,
  BLIND_REVIEW_INSTRUCTIONS,
  type NativeReview
} from '../../../../shared/rpc-contract/agent-blind-review-params'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'

export type ReviewConnection = {
  protocol: 'chat' | 'messages' | 'gemini' | 'responses'
  base: string
  key: string
  model: string
}

const messagesResult = lazyZodSchema(() =>
  z.object({
    type: z.literal('message'),
    role: z.literal('assistant'),
    stop_reason: z.literal('end_turn'),
    content: z.tuple([z.object({ type: z.literal('text'), text: z.string() })])
  })
)

const geminiResult = lazyZodSchema(() =>
  z.object({
    candidates: z.tuple([
      z.object({
        finishReason: z.literal('STOP'),
        content: z.object({
          role: z.literal('model'),
          parts: z.tuple([
            z.strictObject({ text: z.string(), thought: z.literal(false).optional() })
          ])
        })
      })
    ])
  })
)

const responsesResult = lazyZodSchema(() => {
  const message = z.object({
    type: z.literal('message'),
    role: z.literal('assistant'),
    status: z.literal('completed'),
    content: z.tuple([z.object({ type: z.literal('output_text'), text: z.string() })])
  })
  return z.object({
    status: z.literal('completed'),
    output: z.union([
      z.tuple([message]),
      z.tuple([z.object({ type: z.literal('reasoning') }), message])
    ])
  })
})

function readReport(protocol: ReviewConnection['protocol'], result: unknown) {
  switch (protocol) {
    case 'chat':
      return completionSchema.parse(result).choices[0].message.content
    case 'messages':
      return messagesResult.parse(result).content[0].text
    case 'gemini':
      return geminiResult.parse(result).candidates[0].content.parts[0].text
    case 'responses': {
      const output = responsesResult.parse(result).output
      return output.length === 1 ? output[0].content[0].text : output[1].content[0].text
    }
  }
}

function reviewRequest(
  { protocol, key, model }: ReviewConnection,
  content: string,
  effort: NativeReview['effort']
): { path: string; headers: Record<string, string>; body: unknown } {
  const system = BLIND_REVIEW_INSTRUCTIONS
  const bearer = { Authorization: `Bearer ${key}` }
  if (effort && (protocol === 'messages' || protocol === 'gemini')) {
    throw new Error('Unsupported reasoning effort.')
  }
  switch (protocol) {
    case 'chat':
      return {
        path: '/chat/completions',
        headers: bearer,
        body: reviewCompletionBody(model, content, effort)
      }
    case 'responses':
      return {
        path: '/responses',
        headers: bearer,
        body: {
          model,
          instructions: system,
          input: [{ role: 'user', content }],
          store: false,
          stream: false,
          tools: [],
          tool_choice: 'none',
          ...(effort ? { reasoning: { effort } } : {})
        }
      }
    case 'messages':
      return {
        path: '/messages',
        headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
        body: {
          model,
          system,
          messages: [{ role: 'user', content }],
          max_tokens: 8192,
          stream: false
        }
      }
    case 'gemini':
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(model)) {
        throw new Error('Invalid Gemini model ID.')
      }
      return {
        path: `/models/${model}:generateContent`,
        headers: { 'x-goog-api-key': key },
        body: {
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: 'user', parts: [{ text: content }] }]
        }
      }
  }
}

// This is the entire interface to the model. No CLI, provider plugin, session
// handle, inherited headers, history, files, tools or continuation request.
export async function reviewWithModel(
  connection: ReviewConnection,
  content: string,
  effort: NativeReview['effort'],
  signal: AbortSignal
): Promise<string> {
  const base = reviewServiceUrl(connection.base)
  if (
    !base ||
    /[{}$]/.test(connection.base) ||
    !connection.key ||
    /^[!$]|[{}\s\p{Cc}]/u.test(connection.key) ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._:/+-]{0,255}$/.test(connection.model)
  ) {
    throw new Error('Invalid review connection.')
  }
  const { path, headers, body } = reviewRequest(connection, content, effort)
  base.pathname = base.pathname.replace(/\/+$/, '') + path
  signal.throwIfAborted()
  const response = await fetch(base, {
    method: 'POST',
    redirect: 'error',
    credentials: 'omit',
    signal,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body)
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error('Model request failed.')
  }
  const result = await readFetchResponseJsonWithinLimit<unknown>(response, BLIND_REVIEW_BYTES)
  if (
    result &&
    typeof result === 'object' &&
    'model' in result &&
    result.model !== connection.model
  ) {
    throw new Error('Provider changed the requested model.')
  }
  return readReport(connection.protocol, result)
}
