// Grok lists each model's context sizes in its `_meta`, takes a pick as `_meta` on session/set_model
// (never as a config option), and names the size it runs in `model_changed`.

import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { formatContextTokenCount } from '#shared/native-chat/native-chat-context-usage-summary'
import type { AcpDialect } from './acp-dialect'

const tokens = lazyZodSchema(() => z.number().int().positive())
const modelSizesSchema = lazyZodSchema(() =>
  z.looseObject({
    contextWindows: z.array(tokens).min(2),
    totalContextTokens: tokens.optional().catch(undefined),
    contextWindow: tokens.optional().catch(undefined)
  })
)
const modelChangedSchema = lazyZodSchema(() =>
  z.looseObject({
    sessionId: z.string(),
    update: z.looseObject({
      sessionUpdate: z.literal('model_changed'),
      model_id: z.string(),
      context_window_selection: tokens.nullish().catch(undefined)
    })
  })
)

export const GROK_CONTEXT_WINDOWS: NonNullable<AcpDialect['contextWindows']> = {
  read: ({ _meta }) => {
    const parsed = modelSizesSchema.safeParse(_meta)
    if (!parsed.success) {
      return undefined
    }
    const { contextWindows, totalContextTokens, contextWindow } = parsed.data
    const listed = (size: number | undefined): string | undefined =>
      size !== undefined && contextWindows.includes(size) ? String(size) : undefined
    return {
      sizes: contextWindows.map((size) => ({
        value: String(size),
        label: formatContextTokenCount(size)
      })),
      defaultSize: listed(totalContextTokens),
      picked: listed(contextWindow)
    }
  },
  meta: (size) => ({ contextWindow: size === undefined ? undefined : Number(size) }),
  changed: (method, params) => {
    if (method.replace(/^_/, '') !== 'x.ai/session_notification') {
      return undefined
    }
    const parsed = modelChangedSchema.safeParse(params)
    if (!parsed.success) {
      return undefined
    }
    const { sessionId, update } = parsed.data
    const size = update.context_window_selection
    return { sessionId, model: update.model_id, ...(size ? { size: String(size) } : {}) }
  }
}
