import type { BrowserWindow } from 'electron'
import {
  matchesPluginChatDraftImageSignature,
  type PluginChatDraftAttachment,
  type PluginChatDraftQuote
} from '../../../../shared/plugins/workers/plugin-host-api-chat-draft'
import {
  PluginHostCallError,
  type PluginHostCallScope
} from '../../workers/host-api/plugin-host-call-scope'
import { requestPluginViewFromRenderer } from '../../view/plugin-view-renderer-relay'

const CHAT_DRAFT_TIMEOUT_MS = 30_000

/** Validates image signatures and forwards sanitized draft hand-off to the calling window. */
export async function forwardPluginChatDraftToWindow(
  window: BrowserWindow,
  input: {
    text?: string
    quotes?: readonly PluginChatDraftQuote[]
    attachments?: readonly PluginChatDraftAttachment[]
    target?: 'active' | 'pick'
    workspaceId?: string
  },
  surface: 'panel' | 'editor',
  scope: PluginHostCallScope
): Promise<{ delivered: boolean; mode: 'draft' | 'picker'; attachmentsAttached: number }> {
  const attachments = (input.attachments ?? []).map((item) => {
    const bytes = item.bytes instanceof ArrayBuffer ? new Uint8Array(item.bytes) : item.bytes
    if (!matchesPluginChatDraftImageSignature(item.mimeType, bytes)) {
      throw new PluginHostCallError(
        'invalid_params',
        `attachment "${item.name}" bytes do not match ${item.mimeType}`
      )
    }
    return { name: item.name, mimeType: item.mimeType, bytes }
  })
  scope.assertActive()
  const reply = await requestPluginViewFromRenderer(
    window.webContents,
    {
      kind: 'insert-chat-draft',
      surface,
      ...(scope.sessionToken ? { sessionToken: scope.sessionToken } : {}),
      ...(input.text !== undefined ? { text: input.text } : {}),
      ...(input.quotes !== undefined ? { quotes: [...input.quotes] } : {}),
      ...(attachments.length > 0 ? { attachments } : {}),
      target: input.target ?? 'active',
      ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {})
    },
    CHAT_DRAFT_TIMEOUT_MS
  )
  if (!reply.ok) {
    throw new PluginHostCallError(
      reply.code === 'no_workspace'
        ? 'unavailable'
        : reply.code === 'invalid_params'
          ? 'invalid_params'
          : 'action_failed',
      reply.message
    )
  }
  return reply.draft ?? { delivered: false, mode: 'draft', attachmentsAttached: 0 }
}
