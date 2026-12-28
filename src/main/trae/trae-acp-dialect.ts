import { isPlainRecord } from '#shared/validation/plain-record'
import type { AcpDialect } from '../acp/acp-dialects/acp-dialect'

export const TRAE_ACP_DIALECT: AcpDialect = {
  clientCapabilities: { elicitation: { form: {} } },
  // Writing mode resets collaboration, but writing collaboration preserves the permission choice.
  interactionModes: { default: 'default', plan: 'plan', category: 'collaboration_mode' },
  // A fresh process can send msg_0 again after session/resume.
  messageRowId: (id, prompt) => (prompt ? JSON.stringify([prompt, id]) : id),
  permissionContentIsReason: true,
  permissionUsesEditInput: true,
  planApproval: ({ rawInput }) => {
    const text = isPlainRecord(rawInput) && rawInput.proposed_plan
    return typeof text === 'string' && text.trim() ? { kind: 'plan', text } : undefined
  },
  normalizeToolUpdate: (update) => {
    if (update.kind !== 'edit' || update.rawInput != null) {
      return update
    }
    const files = update.content?.flatMap((block) => (block.type === 'diff' ? [block.path] : []))
    return files?.length ? { ...update, rawInput: { files } } : update
  }
}
