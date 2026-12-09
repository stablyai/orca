import { agentSessionInteractionCommand } from '../../../../../../shared/agent-session/options/permissions/agent-session-interaction-mode'
import type { AgentJournalSkillRef } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { structuredAgentSessionBlocksTooLarge } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import {
  structuredAgentSessionSendBody,
  structuredAgentSessionStoredText
} from '../../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { AGENT_SESSION_MESSAGE_TOO_LARGE_PARTS } from '../../../../../../shared/agent-session/failures/agent-session-refusal-notice'
import { agentSessionWriteNoticeText } from '../../messages/notices/agent-session-write-notice-text'
import { translate } from '@/i18n/i18n'
import { imageReferencesToPromptMarkers } from '../../../../../../shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import type { StructuredAgentSessionCommandOutcome } from '../../../../../../shared/agent-session/view/structured-agent-session-composer'
import type { NativeChatStructuredComposerTransport } from './native-chat-structured-composer-transport'
import type { NativeChatComposerImageAttachment } from '../../attachments/chips/native-chat-image-attachment'
import type { StructuredAgentSessionSendRequest } from '../../session/structured/delivery/structured-agent-session-send-slot'

/** The prompt a structured send carries: image chips become `[Image #N]`, numbered by their
 *  attachment order in this message. */
export function nativeChatStructuredPrompt(
  draftText: string,
  attachments: readonly Pick<NativeChatComposerImageAttachment, 'id'>[]
): string {
  return imageReferencesToPromptMarkers(
    draftText,
    attachments.map((attachment) => attachment.id)
  )
}

/** The words that prompt is stored as, and read back by Rewind and a queued edit. */
export function nativeChatStructuredStoredPrompt(
  draftText: string,
  attachments: readonly Pick<NativeChatComposerImageAttachment, 'id'>[]
): string {
  return structuredAgentSessionStoredText(nativeChatStructuredPrompt(draftText, attachments))
}

export async function dispatchNativeChatStructuredComposerText(
  transport: NativeChatStructuredComposerTransport,
  draftText: string,
  attachments: readonly NativeChatComposerImageAttachment[] = [],
  skills: readonly AgentJournalSkillRef[] = [],
  intent: Pick<
    StructuredAgentSessionSendRequest,
    'alternate' | 'prepareAttachments' | 'onSettled' | 'replyCustody' | 'targetSelection'
  > = {},
  onPending?: () => void
): Promise<Omit<StructuredAgentSessionCommandOutcome, 'handled'> & { revealsTranscript: boolean }> {
  const prompt = nativeChatStructuredPrompt(draftText, attachments)
  const pickedModeSkill =
    agentSessionInteractionCommand(transport.agent ?? 'codex', prompt) !== null &&
    skills.some((skill) => prompt.trimEnd() === `/${skill.name}`)
  // A sent command releases the draft now, as a pending message does; a refusal hands it back.
  const { handled, ...command } = pickedModeSkill
    ? { handled: false, accepted: false, error: null }
    : await transport.dispatchCommand(prompt, onPending)
  // Commands already reveal at keypress; messages reveal unless admitted as queued cards.
  if (handled) {
    return { ...command, revealsTranscript: false }
  }
  // The composer still owns its draft until admission, so refusal must precede the handoff.
  const body = structuredAgentSessionSendBody(
    prompt,
    attachments.map(({ path }) => ({ path, previewUri: '' }))
  )
  if (structuredAgentSessionBlocksTooLarge(body.blocks)) {
    return {
      accepted: false,
      error: agentSessionWriteNoticeText([...AGENT_SESSION_MESSAGE_TOO_LARGE_PARTS]),
      revealsTranscript: false
    }
  }
  const request = { ...(skills.length > 0 ? { skills } : {}), ...intent }
  const admission =
    Object.keys(request).length > 0
      ? transport.send(prompt, attachments, request)
      : transport.send(prompt, attachments)
  if (admission instanceof Promise) {
    onPending?.()
  }
  const requiresSession =
    attachments.length > 0 || intent.prepareAttachments !== undefined || skills.length > 0
  const accepted = await admission
  return {
    accepted: accepted !== false,
    error:
      accepted === false
        ? (transport.sendBlockedReason ??
          (requiresSession ? transport.sessionPendingNotice : undefined) ??
          translate(
            'components.native-chat.composer.sendTemporarilyBlocked',
            "Can't send right now — wait for the current action to finish"
          ))
        : null,
    revealsTranscript: accepted === true
  }
}
