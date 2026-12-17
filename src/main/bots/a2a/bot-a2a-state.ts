import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'

const Client = lazyZodSchema(() =>
  z.object({ id: z.string(), name: z.string(), digest: z.string() })
)
const Publication = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    botId: z.string(),
    baseUrl: z.string(),
    description: z.string(),
    clients: z.array(Client)
  })
)
const Context = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    publicationId: z.string(),
    clientId: z.string(),
    sessionId: z.string(),
    runtime: z.string().optional(),
    sessionInterrupted: z.boolean().optional()
  })
)
const Receipt = lazyZodSchema(() =>
  z.object({
    key: z.string(),
    publicationId: z.string(),
    clientId: z.string(),
    fingerprint: z.string(),
    contextId: z.string(),
    replyId: z.string(),
    reply: z.string().optional(),
    input: z.string().optional(),
    inputPruned: z.boolean().optional(),
    error: z.string().optional()
  })
)
export const State = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    publications: z.array(Publication),
    contexts: z.array(Context),
    receipts: z.array(Receipt)
  })
)
export type A2aPublication = z.infer<typeof Publication>
export type A2aContext = z.infer<typeof Context>
export type A2aReceipt = z.infer<typeof Receipt>
export type A2aState = z.infer<typeof State>

export function interruptedA2aSettlement(state: A2aState, key?: string): A2aState {
  const pending = state.receipts.filter((receipt) =>
    key ? receipt.key === key : receipt.reply === undefined && !receipt.error
  )
  if (!pending.length) {
    if (key) {
      throw new Error('A2A settlement receipt is missing')
    }
    return state
  }
  const keys = new Set(pending.map((receipt) => receipt.key))
  const contexts = new Set(pending.map((receipt) => receipt.contextId))
  return {
    ...state,
    contexts: state.contexts.map((context) =>
      contexts.has(context.id) ? { ...context, sessionInterrupted: true } : context
    ),
    receipts: state.receipts.map((receipt) =>
      keys.has(receipt.key)
        ? {
            ...receipt,
            reply: undefined,
            input: undefined,
            error: 'Settlement was interrupted; it will not be repeated'
          }
        : receipt
    )
  }
}
