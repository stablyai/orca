import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { getCompiledSchema } from '../../schema-validation/zod-schema-compilation'
import {
  SessionNotificationSchema,
  type SessionNotification
} from '../generated/acp-protocol.generated'

export const acpNotificationEnvelopeSchema = lazyZodSchema(() =>
  z.looseObject({
    sessionId: z.string(),
    update: z.looseObject({ sessionUpdate: z.string() }),
    _meta: z.looseObject({ isReplay: z.boolean().optional() }).nullish()
  })
)

const updateEnvelopeSchema = lazyZodSchema(() =>
  z.looseObject({
    sessionId: z.string(),
    update: z.looseObject({ sessionUpdate: z.string() })
  })
)

export type AcpSessionEvent =
  | { kind: 'known'; notification: SessionNotification }
  | { kind: 'unrecognized'; sessionId: string; raw: z.infer<typeof updateEnvelopeSchema> }

/** Preserve unknown updates; reject malformed envelopes. */
export function readAcpSessionEvent(
  params: unknown,
  messageIdNamespace?: string
): AcpSessionEvent | null {
  const envelope = updateEnvelopeSchema.safeParse(params)
  if (!envelope.success) {
    return null
  }
  const parsed = getCompiledSchema(SessionNotificationSchema).safeParse(params)
  if (parsed.success && messageIdNamespace) {
    const { update } = parsed.data
    if (
      (update.sessionUpdate === 'agent_message_chunk' ||
        update.sessionUpdate === 'agent_thought_chunk') &&
      update.messageId
    ) {
      return {
        kind: 'known',
        notification: {
          ...parsed.data,
          update: { ...update, messageId: JSON.stringify([messageIdNamespace, update.messageId]) }
        }
      }
    }
  }
  return parsed.success
    ? { kind: 'known', notification: parsed.data }
    : { kind: 'unrecognized', sessionId: envelope.data.sessionId, raw: envelope.data }
}
