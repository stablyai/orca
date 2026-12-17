import {
  agentImagePasteWrites,
  getAgentImageHandling
} from '../../../../../../../shared/native-chat/input/composer/agent-image-paste'
import { agentImagePastePath } from '../../../../../../../shared/native-chat/input/composer/agent-image-paste-path'
import type { AgentType } from '../../../../../../../shared/agent-status/contracts/agent-status-types'
import {
  BRACKETED_PASTE_END,
  BRACKETED_PASTE_START
} from '../../../../../../../shared/terminal/input/terminal-bracketed-paste-text'
import { buildNativeChatImagePasteBytes } from '../../../../../../../shared/native-chat/input/composer/native-chat-paste-bytes'
import type { NativeChatSendOptions } from './native-chat-input-clear'
import { sendNativeChatMessage, type NativeChatSendHandle } from './native-chat-runtime-send'

export const NATIVE_CHAT_IMAGE_ATTACHMENT_SETTLE_MS = 300

export function sendNativeChatMessageWithImageAttachments(
  agent: AgentType,
  ptyId: string,
  text: string,
  imagePaths: readonly string[],
  options?: NativeChatSendOptions
): NativeChatSendHandle {
  if (imagePaths.length === 0) {
    return sendNativeChatMessage(ptyId, text, options)
  }
  const hasCaption = text.trim().length > 0
  const writes = agentImagePasteWrites(
    agent,
    imagePaths.map((path) => buildNativeChatImagePasteBytes(agentImagePastePath(agent, path))),
    hasCaption
  )
  return sendNativeChatMessage(ptyId, text, options, {
    writes,
    mentions: typedImageMentions(agent, writes),
    captionDelayMs: hasCaption ? NATIVE_CHAT_IMAGE_ATTACHMENT_SETTLE_MS : null
  })
}

/** Agents without image paste get `@path` mentions, which their input line shows as text. */
function typedImageMentions(agent: AgentType, writes: readonly string[]): string {
  if (getAgentImageHandling(agent) === 'attachment') {
    return ''
  }
  return writes
    .map((write) => write.replace(BRACKETED_PASTE_START, '').replace(BRACKETED_PASTE_END, ''))
    .join('')
}
