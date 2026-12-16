// Pasted text uses the execution host's ordinary attachment store so sends claim it with the chat.
import { randomUUID } from 'node:crypto'
import { app } from 'electron'
import { translateMain } from '../../i18n/main-i18n'
import {
  agentSessionTextAttachmentName,
  type AgentSessionAttachmentClipboardTarget
} from '../../../shared/agent-session/agent-session-attachments'
import { assertClipboardTextWithinLimit } from '../../../shared/clipboard/clipboard-text'
import { uploadPasteToAgentSessionAttachments } from '../../ipc/agent-attachments/agent-session-attachment-upload'
import type { AgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store'

export type SavePastedTextAsFileArgs = {
  text: string
  /** Names the file after this, e.g. an attached chat's title; absent saves it as pasted text. */
  title?: string
  /** With `agentSessionAttachment`: the paired server whose chat stores the file. */
  runtimeEnvironmentId?: string | null
  agentSessionAttachment?: AgentSessionAttachmentClipboardTarget
}

export async function savePastedTextAsFile(
  args: SavePastedTextAsFileArgs,
  localStore?: () => Promise<AgentSessionAttachmentStore | null>
): Promise<string> {
  if (typeof args?.text !== 'string') {
    throw new Error('Pasted text is missing.')
  }
  assertClipboardTextWithinLimit(args.text)
  const buffer = Buffer.from(args.text, 'utf8')
  const name = agentSessionTextAttachmentName(args.title, Date.now(), randomUUID())
  const runtimeEnvironmentId = args.runtimeEnvironmentId?.trim()
  if (runtimeEnvironmentId && args.agentSessionAttachment) {
    return uploadPasteToAgentSessionAttachments(
      args.agentSessionAttachment,
      runtimeEnvironmentId,
      app.getPath('userData'),
      buffer,
      name,
      translateMain
    )
  }
  const store = await localStore?.()
  if (!store) {
    throw new Error('The chat attachment store is not ready.')
  }
  return store.storeFile(name, buffer)
}
