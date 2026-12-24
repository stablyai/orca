import type { AgentJournalSkillRef } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_MESSAGE_TOO_LARGE_PARTS } from '../../../../../../src/shared/agent-session/failures/agent-session-refusal-notice'
import {
  codexPickedSkillText,
  SkillRefLimitError,
  structuredAgentSessionSendBody,
  type StructuredAgentSessionAttachment
} from '../../../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import { structuredAgentSessionBlocksTooLarge } from '../../../../../../src/shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import { translate } from '../../../../i18n/mobile-i18n'
import { mobileAgentSessionWriteNoticeText } from '../../agent-session/agent-session-write-notice-copy'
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
  | {
      ok: false
      reason: 'too-large'
      error: string
    }

export function mobileStructuredMessageText(
  agent: string | null,
  text: string,
  objective: string | null,
  fallbackSkills: readonly AgentJournalSkillRef[] = []
): string {
  if (objective !== null) {
    return `/goal ${objective}`
  }
  return agent === 'codex' ? codexPickedSkillText(text, fallbackSkills) : text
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
  if (structuredAgentSessionBlocksTooLarge(body.blocks)) {
    return {
      ok: false,
      reason: 'too-large',
      error: mobileAgentSessionWriteNoticeText(AGENT_SESSION_MESSAGE_TOO_LARGE_PARTS, translate)
    }
  }
  return { ok: true, wireText, imageAttachments, body }
}
