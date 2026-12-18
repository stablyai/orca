import {
  hasNativeChatStagedFiles,
  hasRestoredNativeChatDraftPaths,
  captureNativeChatStagedInput
} from '../../drafts/native-chat-draft-attachment-staging'
import type { prepareNativeChatAnnotatedMessage } from '../../annotations/native-chat-annotation-delivery'
import {
  agentSessionInteractionCommand,
  parseAgentSessionInteractionCommand,
  type AgentSessionInteractionCommand
} from '../../../../../../shared/agent-session/options/permissions/agent-session-interaction-mode'
import {
  isStructuredAgentSessionHostCommand,
  type StructuredAgentSessionCommandOutcome
} from '../../../../../../shared/agent-session/view/structured-agent-session-composer'
import type { AgentJournalSkillRef } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { formatAgentTypeLabel } from '../../../../../../shared/agent-status/presentation/agent-type-label'
import { isTuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import {
  MAX_SKILL_REFS,
  structuredAgentSessionBlocksTooLarge
} from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import {
  SkillRefLimitError,
  agentSessionSendBodyFingerprint,
  structuredAgentSessionSendBody,
  structuredAgentSessionStoredText
} from '../../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { nativeChatNoticeFromError } from '../controls/native-chat-composer-notice'
import { AGENT_SESSION_MESSAGE_TOO_LARGE_PARTS } from '../../../../../../shared/agent-session/failures/agent-session-refusal-notice'
import { agentSessionWriteNoticeText } from '../../messages/notices/agent-session-write-notice-text'
import { translate } from '@/i18n/i18n'
import { imageReferencesToPromptMarkers } from '../../../../../../shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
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

export function classifyNativeChatStructuredSubmission(
  agent: AgentType,
  text: string,
  pickedModeSkill: boolean,
  transport: NativeChatStructuredComposerTransport
): { hostCommand: boolean; interactionPrefix: AgentSessionInteractionCommand | null } {
  const parsed =
    !pickedModeSkill && transport.optionSnapshot.some((entry) => entry.id === 'interactionMode')
      ? parseAgentSessionInteractionCommand(agent, text)
      : null
  return {
    interactionPrefix: parsed !== null && parsed.prompt !== '' ? parsed : null,
    hostCommand:
      !pickedModeSkill &&
      isStructuredAgentSessionHostCommand(
        text,
        transport.threadGoal !== undefined,
        agent,
        transport.optionSnapshot,
        transport.mcpPanel !== undefined,
        transport
      )
  }
}

export function nativeChatStructuredSendFailureNotice(
  agent: AgentType,
  hostCommand: boolean,
  error: unknown
) {
  return nativeChatNoticeFromError(
    error,
    error instanceof SkillRefLimitError
      ? translate(
          'components.native-chat.composer.tooManySkills',
          'Your message was not sent to {{agent}}. Keep at most {{limit}} selected skill files and try again.',
          {
            agent: isTuiAgent(agent) ? getAgentLabel(agent) : formatAgentTypeLabel(agent),
            limit: MAX_SKILL_REFS
          }
        )
      : agentSessionWriteNoticeText([hostCommand ? 'notDoneCommand' : 'notDoneSend'])
  )
}

export async function dispatchNativeChatStructuredComposerText(
  transport: NativeChatStructuredComposerTransport,
  draftText: string,
  attachments: readonly NativeChatComposerImageAttachment[] = [],
  skills: readonly AgentJournalSkillRef[] = [],
  intent: Pick<
    StructuredAgentSessionSendRequest,
    | 'alternate'
    | 'onCreated'
    | 'onIssued'
    | 'prepareAttachments'
    | 'onSettled'
    | 'replyCustody'
    | 'targetSelection'
  > & { interactionModeCommand?: string; admissionError?: () => string | undefined } = {},
  onPending?: () => void
): Promise<Omit<StructuredAgentSessionCommandOutcome, 'handled'> & { revealsTranscript: boolean }> {
  const prompt = nativeChatStructuredPrompt(draftText, attachments)
  const { interactionModeCommand, admissionError, ...sendIntent } = intent
  if (!interactionModeCommand) {
    const pickedModeSkill =
      agentSessionInteractionCommand('codex', prompt) !== null &&
      skills.some((skill) => prompt.trimEnd().toLowerCase() === `/${skill.name}`.toLowerCase())
    // A sent command releases the draft now, as a pending message does; a refusal hands it back.
    const { handled, ...command } = pickedModeSkill
      ? { handled: false, accepted: false, error: null }
      : await transport.dispatchCommand(prompt, onPending)
    // Commands already reveal at keypress; messages reveal unless admitted as queued cards.
    if (handled) {
      return { ...command, revealsTranscript: false }
    }
  }
  // The composer still owns its draft until admission, so refusal must precede the handoff.
  const body = structuredAgentSessionSendBody(
    prompt,
    attachments.map(({ path }) => ({ path, previewUri: '' })),
    skills
  )
  if (structuredAgentSessionBlocksTooLarge(body.blocks)) {
    return {
      accepted: false,
      error: agentSessionWriteNoticeText([...AGENT_SESSION_MESSAGE_TOO_LARGE_PARTS]),
      revealsTranscript: false
    }
  }
  if (interactionModeCommand) {
    const modeCommand = await transport.dispatchCommand(interactionModeCommand, undefined, {
      requireConfirmed: true
    })
    if (!modeCommand.handled || !modeCommand.accepted) {
      return {
        accepted: false,
        error: modeCommand.error,
        ...(modeCommand.refusedWhile ? { refusedWhile: modeCommand.refusedWhile } : {}),
        revealsTranscript: false
      }
    }
  }
  const request = { ...(skills.length > 0 ? { skills } : {}), ...sendIntent }
  const admission =
    Object.keys(request).length > 0
      ? transport.send(prompt, attachments, request)
      : transport.send(prompt, attachments)
  if (admission instanceof Promise) {
    onPending?.()
  }
  const requiresSession =
    attachments.length > 0 ||
    sendIntent.onCreated !== undefined ||
    sendIntent.prepareAttachments !== undefined ||
    skills.length > 0
  const accepted = await admission
  return {
    accepted: accepted !== false,
    error:
      accepted === false
        ? (admissionError?.() ??
          transport.sendBlockedReason ??
          (requiresSession ? transport.sessionPendingNotice : undefined) ??
          translate(
            'components.native-chat.composer.sendTemporarilyBlocked',
            "Can't send right now — wait for the current action to finish"
          ))
        : null,
    revealsTranscript: accepted === true
  }
}

export function structuredDeliveryCallbacks(
  annotated: ReturnType<typeof prepareNativeChatAnnotatedMessage> | null,
  staged: ReturnType<typeof captureNativeChatStagedInput> | undefined,
  transport: NativeChatStructuredComposerTransport
): Pick<
  StructuredAgentSessionSendRequest,
  'onCreated' | 'onIssued' | 'onSettled' | 'prepareAttachments'
> & { admissionError?: () => string | undefined } {
  if (!staged && !annotated?.hasAnnotations) {
    return {}
  }
  let messageId: string | undefined
  let reservationError: string | undefined
  const fingerprintOf = (body: Parameters<typeof agentSessionSendBodyFingerprint>[1] | undefined) =>
    body && transport.sessionId
      ? agentSessionSendBodyFingerprint(transport.sessionId, body)
      : undefined
  return {
    ...(staged && {
      prepareAttachments: (input, _, controls) => staged.prepare(input, transport, controls)
    }),
    ...(annotated?.hasAnnotations && {
      onCreated: (id, body) => {
        if (!annotated.reserve(id, { payloadFingerprint: fingerprintOf(body), unissued: true })) {
          reservationError = annotated.persistenceError() ?? 'Annotations could not be saved.'
          return false
        }
        messageId = id
        return true
      },
      onIssued: (body) => {
        if (messageId) {
          return annotated.markIssued(messageId, fingerprintOf(body))
        }
        return true
      },
      admissionError: () => reservationError
    }),
    onSettled: (outcome) => {
      staged?.release()
      if (!messageId) {
        return
      }
      if (outcome === 'recorded') {
        annotated?.markAdmitted(messageId)
      } else if (outcome === 'returned' || outcome === 'dropped') {
        annotated?.release(messageId)
      }
    }
  }
}

export function captureStructuredStagedInput(
  draftScopeKey: string,
  structuredTransport: NativeChatStructuredComposerTransport,
  text: string,
  attachments: readonly NativeChatComposerImageAttachment[]
) {
  return !structuredTransport.attachmentStagingScope &&
    (hasNativeChatStagedFiles(draftScopeKey) ||
      (structuredTransport.runtimeEnvironmentId !== null &&
        hasRestoredNativeChatDraftPaths(draftScopeKey)))
    ? captureNativeChatStagedInput(draftScopeKey, { text, attachments })
    : undefined
}
