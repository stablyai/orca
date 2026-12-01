import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { AcpConversationBackend } from '../acp/launch/acp-launch-contract'
import { savedChatAuthOverridesAgyHost } from './antigravity-chat-route'

const MAX_CURSOR_LENGTH = 4096
const cursorSchema = lazyZodSchema(() =>
  z.strictObject({
    v: z.literal(1),
    auth: z.enum(['agy-login', 'gemini-api-key', 'agent-platform']),
    model: z.string().min(1).max(256).optional()
  })
)

export function readAgyConversationBackend(cursor: string | undefined) {
  if (!cursor || cursor.length > MAX_CURSOR_LENGTH) {
    return undefined
  }
  try {
    return cursorSchema.safeParse(JSON.parse(cursor)).data
  } catch {
    return undefined
  }
}

function authRoute({ antigravityChatAuth }: Parameters<AcpConversationBackend['record']>[0]) {
  return savedChatAuthOverridesAgyHost(antigravityChatAuth)
    ? antigravityChatAuth.method
    : 'agy-login'
}

export const AGY_CONVERSATION_BACKEND: AcpConversationBackend = {
  record: (launch, response, cursor) => {
    const recorded = readAgyConversationBackend(cursor)
    const option = response.configOptions?.find(({ category }) => category === 'model')
    const model =
      response.models?.currentModelId ||
      (option?.type === 'select' ? option.currentValue : undefined) ||
      recorded?.model
    return JSON.stringify({
      v: 1,
      auth: recorded?.auth ?? authRoute(launch),
      ...(model && model.length <= 256 ? { model } : {})
    })
  },
  movedBeforeResume: (cursor, launch) => {
    const recorded = readAgyConversationBackend(cursor)
    return recorded !== undefined && recorded.auth !== authRoute(launch)
  },
  movedAfterResume: (cursor, { models }) => {
    const model = models?.currentModelId || readAgyConversationBackend(cursor)?.model
    return Boolean(
      model &&
      models &&
      models.availableModels.length > 0 &&
      !models.availableModels.some(({ modelId }) => modelId === model)
    )
  }
}
