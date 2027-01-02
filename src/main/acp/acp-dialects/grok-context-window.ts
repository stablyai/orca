// Grok lists each model's context sizes in its `_meta`, takes a pick as `_meta` on session/set_model
// (never as a config option), and names the size it runs in `model_changed`.

import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { formatContextTokenCount } from '#shared/native-chat/native-chat-context-usage-summary'
import {
  SessionModelStateSchema,
  type ModelInfo,
  type SessionModelState
} from '../generated/acp-protocol.generated'
import type { AcpDialect, AcpModelContextWindows } from './acp-dialect'

const tokens = lazyZodSchema(() => z.number().int().positive())
const optionalTokens = lazyZodSchema(() => tokens.nullish().catch(undefined))
const modelSizesSchema = lazyZodSchema(() =>
  z.looseObject({
    contextWindows: z.array(tokens).optional().catch(undefined),
    totalContextTokens: optionalTokens,
    contextWindow: optionalTokens
  })
)
const modelChangedSchema = lazyZodSchema(() =>
  z.looseObject({
    sessionId: z.string(),
    update: z.looseObject({
      sessionUpdate: z.literal('model_changed'),
      model_id: z.string(),
      context_window_selection: optionalTokens
    })
  })
)

function sizesOf(model: Pick<ModelInfo, '_meta'>) {
  const { contextWindows, totalContextTokens, contextWindow } =
    modelSizesSchema.safeParse(model._meta).data ?? {}
  const sizes = [...new Set(contextWindows)]
  // Grok 1.x keeps naming the last pick under a model that does not list it, which runs its own.
  const picked = contextWindow && sizes.includes(contextWindow) ? contextWindow : undefined
  return { sizes, own: totalContextTokens ?? undefined, picked }
}

/** The window a model works in. */
export function grokModelWindow(model: Pick<ModelInfo, '_meta'>): number | undefined {
  const { own, picked } = sizesOf(model)
  return picked ?? own
}

function read(model: ModelInfo): AcpModelContextWindows | undefined {
  const { sizes, own, picked } = sizesOf(model)
  return sizes.length > 1
    ? {
        sizes: sizes.map((size) => ({
          value: String(size),
          label: formatContextTokenCount(size)
        })),
        defaultSize: own && sizes.includes(own) ? String(own) : undefined,
        picked: picked ? String(picked) : undefined
      }
    : undefined
}

const withSizes = (model: ModelInfo, meta: Record<string, unknown>): ModelInfo => ({
  ...model,
  _meta: { ...model._meta, ...meta }
})

function update(
  state: SessionModelState,
  sessionId: string,
  method: string,
  params: unknown
): SessionModelState | undefined {
  const notice = method.replace(/^_/, '')
  if (notice === 'x.ai/session_notification') {
    const changed = modelChangedSchema.safeParse(params).data
    return changed?.sessionId === sessionId
      ? {
          ...state,
          availableModels: state.availableModels.map((model) =>
            model.modelId === changed.update.model_id
              ? withSizes(model, {
                  contextWindow: changed.update.context_window_selection ?? undefined
                })
              : model
          )
        }
      : undefined
  }
  // A relisting is the account's, not the session's, so only what each model offers is taken.
  const listed =
    notice === 'x.ai/models/update' ? SessionModelStateSchema.safeParse(params).data : undefined
  return listed
    ? {
        ...state,
        availableModels: state.availableModels.map((model) => {
          const next = listed.availableModels.find(({ modelId }) => modelId === model.modelId)
          return next
            ? withSizes(model, {
                contextWindows: next._meta?.contextWindows,
                totalContextTokens: next._meta?.totalContextTokens
              })
            : model
        })
      }
    : undefined
}

export const GROK_CONTEXT_WINDOWS: NonNullable<AcpDialect['contextWindows']> = {
  read,
  meta: (size) => ({ contextWindow: Number(size) }),
  update
}
