import type { AgentJournalSkillRef } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import {
  SkillRefLimitError,
  structuredAgentSessionSendBody,
  type StructuredAgentSessionAttachment
} from '../../../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import { nativeChatTextWithFileReferences } from '../attachments/mobile-native-chat-file-attachment'

export type StructuredMobileSendAttachment =
  | (StructuredAgentSessionAttachment & { kind?: 'image'; id?: string })
  | { kind: 'file'; id?: string; path: string }

export type PreparedMobileStructuredSendBody =
  | {
      ok: true
      wireText: string
      imageAttachments: StructuredAgentSessionAttachment[]
      body: ReturnType<typeof structuredAgentSessionSendBody>
    }
  | {
      ok: false
      reason: 'skill-limit' | 'empty'
    }

export function prepareMobileStructuredSendBody(
  text: string,
  sendAttachments: readonly StructuredMobileSendAttachment[],
  skills: readonly AgentJournalSkillRef[]
): PreparedMobileStructuredSendBody {
  const imageAttachments: StructuredAgentSessionAttachment[] = []
  const files: { path: string }[] = []
  for (const attachment of sendAttachments) {
    if (attachment.kind === 'file') {
      files.push(attachment)
    } else {
      imageAttachments.push(attachment)
    }
  }
  const wireText = nativeChatTextWithFileReferences(text, files)
  let body: ReturnType<typeof structuredAgentSessionSendBody>
  try {
    body = structuredAgentSessionSendBody(wireText, imageAttachments, skills)
  } catch (error) {
    if (!(error instanceof SkillRefLimitError)) {
      throw error
    }
    return { ok: false, reason: 'skill-limit' }
  }
  if (body.blocks.length === 0) {
    return { ok: false, reason: 'empty' }
  }
  return { ok: true, wireText, imageAttachments, body }
}
