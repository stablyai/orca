import * as z from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { CompactionUpdate, SessionUpdate } from '../generated/acp-protocol.generated'
import type { AcpDialect } from './acp-dialect'

const compactionMetaSchema = lazyZodSchema(() =>
  z.looseObject({
    'dev.muse': z.looseObject({ compaction: z.looseObject({}) })
  })
)

// Muse reports both /compact and its own compactions as a tool call with this marker (1.5.5).
function compactionUpdate(update: SessionUpdate): CompactionUpdate | undefined {
  if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') {
    return undefined
  }
  if (!compactionMetaSchema.safeParse(update._meta).success) {
    return undefined
  }
  const { status } = update
  return {
    compactionId: update.toolCallId,
    status: status === 'completed' || status === 'failed' ? status : 'in_progress'
  }
}

export const MUSE_ACP_DIALECT: AcpDialect = {
  clientCapabilities: { elicitation: { form: {} } },
  compactCommandIsOptional: true,
  compactionReply: (reply) =>
    reply.trim() === 'Nothing to compact.'
      ? { outcome: 'skipped', detail: reply.trim() }
      : undefined,
  compactionUpdate
}
