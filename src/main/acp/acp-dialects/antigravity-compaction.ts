import type { AcpCompactionReply } from './acp-dialect'

// Standalone `/compact` ends silently; summarization errors stream error steps and empty/already-compacted sessions fall through to the model.
const COMPACTION_ERROR =
  /^(?:\u26a0\s*)?(?:context summarization:\s*|Agent execution terminated due to error\.?$)/i

/** Maps Antigravity's standalone `/compact` reply text to an ACP compaction outcome. */
export function antigravityCompactionReply(text: string): AcpCompactionReply | undefined {
  const reply = text.trim()
  if (!reply) {
    return undefined
  }
  return COMPACTION_ERROR.test(reply)
    ? { outcome: 'failed', detail: reply.replace(/^\u26a0\s*/, '') }
    : { outcome: 'skipped', detail: '' }
}
