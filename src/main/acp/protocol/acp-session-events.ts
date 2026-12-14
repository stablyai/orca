import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { getCompiledSchema } from '../../schema-validation/zod-schema-compilation'
import {
  SessionNotificationSchema,
  type SessionNotification
} from '../generated/acp-protocol.generated'
import { namespaceAcpMessageIds } from '../transport/acp-process-scoped-message-ids'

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
  return parsed.success
    ? {
        kind: 'known',
        notification: namespaceAcpMessageIds(parsed.data, messageIdNamespace)
      }
    : { kind: 'unrecognized', sessionId: envelope.data.sessionId, raw: envelope.data }
}
