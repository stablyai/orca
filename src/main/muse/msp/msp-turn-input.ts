// Bounded message-to-MSP turn input encoding for MuseMspSession.

import {
  AGENT_SESSION_ATTACHMENT_MAX_BYTES,
  AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT,
  AGENT_SESSION_MESSAGE_IMAGE_MAX_TOTAL_BYTES
} from '#shared/agent-session/agent-session-attachments'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '#shared/concurrency/abort-signal-reason'
import {
  agentSessionFailureFact,
  type AgentSessionAttachmentProblem,
  type SubmissionRejectionFact
} from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { messageWords } from '#shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import {
  NodeFileNotRegularError,
  NodeFileReadTooLargeError,
  readNodeFileWithinLimit
} from '#shared/file-content/node-bounded-file-reader'
import { detectImageFileSignature } from '#shared/file-content/image-file-signature'
import { agentInlineImageMimeType } from '#shared/native-chat/input/composer/agent-inline-image-types'
import { dispatchedBody } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-handover-dispatch'
import type { AgentSessionDispatchOutcome } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { AgentSessionPrependedContext } from '../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import { isMuseBuiltinCommand, type MuseMspSessionSkillCatalog } from './msp-model-catalog'
import { MSP_ERROR_CODES, MspRpcError, type MspTurnInputPart } from './msp-protocol'

export type { MuseMspSessionSkillCatalog } from './msp-model-catalog'

class MuseTurnInputError extends Error {
  constructor(
    message: string,
    readonly failure: SubmissionRejectionFact
  ) {
    super(message)
    this.name = 'MuseTurnInputError'
  }
}

function museAttachmentError(
  message: string,
  attachment: AgentSessionAttachmentProblem
): MuseTurnInputError {
  return new MuseTurnInputError(
    message,
    agentSessionFailureFact('attachmentInvalid', { attachment, neverReachedAgent: true })
  )
}

export function attachmentRejectionOutcome(error: unknown): AgentSessionDispatchOutcome {
  const fact =
    error instanceof MuseTurnInputError
      ? error.failure
      : agentSessionFailureFact('attachmentUnreadable', { neverReachedAgent: true })
  return {
    state: 'rejected',
    ...agentSessionFailureWords(fact, { agentName: 'Muse', surface: 'rejection' })
  }
}

export async function buildMspTurnInputParts(
  body: AgentJournalMessageItem,
  signal?: AbortSignal
): Promise<MspTurnInputPart[]> {
  const parts: MspTurnInputPart[] = []
  let imageCount = 0
  let totalImageBytes = 0
  for (const block of body.blocks) {
    if (block.type === 'text') {
      if (block.text.length > 0) {
        parts.push({ type: 'text', text: block.text })
      }
      continue
    }
    if (block.type === 'image-ref' && block.path) {
      imageCount += 1
      if (imageCount > AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT) {
        throw museAttachmentError(
          `Muse accepts at most ${AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT} images per turn`,
          { reason: 'tooMany', limit: AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT }
        )
      }
      const extensionMediaType = agentInlineImageMimeType(block.path)
      if (!extensionMediaType) {
        throw museAttachmentError(`Unsupported image type for Muse: ${block.path}`, {
          reason: 'unsupportedType'
        })
      }
      let bytes: Buffer
      try {
        bytes = (
          await readNodeFileWithinLimit(block.path, AGENT_SESSION_ATTACHMENT_MAX_BYTES, {
            regularFileOnly: true,
            ...(signal ? { signal } : {})
          })
        ).buffer
      } catch (error) {
        if (error instanceof NodeFileNotRegularError) {
          throw museAttachmentError(`Image attachment is not a regular file: ${block.path}`, {
            reason: 'notAFile'
          })
        }
        if (error instanceof NodeFileReadTooLargeError) {
          throw museAttachmentError('Image attachment exceeds maximum size for Muse', {
            reason: 'tooLarge',
            limit: AGENT_SESSION_ATTACHMENT_MAX_BYTES
          })
        }
        throw error
      }
      totalImageBytes += bytes.byteLength
      if (totalImageBytes > AGENT_SESSION_MESSAGE_IMAGE_MAX_TOTAL_BYTES) {
        throw museAttachmentError('Image attachments exceed maximum total size for Muse', {
          reason: 'totalTooLarge',
          limit: AGENT_SESSION_MESSAGE_IMAGE_MAX_TOTAL_BYTES
        })
      }
      const mediaType = detectImageFileSignature(bytes)?.mimeType ?? extensionMediaType
      parts.push({
        type: 'image',
        mediaType,
        base64Data: bytes.toString('base64')
      })
    }
  }
  if (parts.length === 0) {
    parts.push({ type: 'text', text: '' })
  }
  return parts
}

const LEADING_SKILL_TOKEN = /^\/([^\s/]+)(?:\s+([\s\S]*))?$/

function parseMuseSkillCandidate(
  body: AgentJournalMessageItem,
  prepended?: AgentSessionPrependedContext
) {
  const auto = body.origin === 'automation-run'
  const firstImg = body.blocks.findIndex((b) => b.type === 'image-ref')
  const displayText = messageWords(body)
  const [, selector, args] = (displayText && LEADING_SKILL_TOKEN.exec(displayText)) || []
  const tokenEnd = selector ? 1 + selector.length : 0
  const hasPrepend =
    prepended && ('blocks' in prepended ? prepended.blocks : prepended.textChars) > 0
  const badBlock = body.blocks.some(
    (b, i) =>
      (b.type !== 'text' && b.type !== 'image-ref') ||
      (b.type === 'text' && b.text.length > 0 && firstImg !== -1 && i > firstImg)
  )
  if (
    !selector ||
    isMuseBuiltinCommand(selector) ||
    body.kind !== 'message' ||
    body.role !== 'user' ||
    body.command ||
    body.sentAs ||
    body.from ||
    hasPrepend ||
    badBlock ||
    ((body.origin || body.memorySource) && !auto) ||
    (auto && (!body.automationRun || tokenEnd > body.automationRun.instructionsLength)) ||
    body.quoted?.some(([s, e]) => s < tokenEnd && e > 0)
  ) {
    return null
  }
  return { selector, ...(args ? { args } : {}), displayText }
}

export function createMuseFreshTurnSkillState(
  initialBody: AgentJournalMessageItem,
  initialPrepended: AgentSessionPrependedContext | undefined,
  skills: MuseMspSessionSkillCatalog | undefined
) {
  let candidate = parseMuseSkillCandidate(initialBody, initialPrepended)
  let sentSelector: string | undefined
  const ownBlocks = !initialPrepended
    ? initialBody.blocks
    : 'blocks' in initialPrepended
      ? initialBody.blocks.slice(initialPrepended.blocks)
      : [
          {
            type: 'text' as const,
            text: messageWords(initialBody).slice(initialPrepended.textChars)
          }
        ]
  const ownBody: AgentJournalMessageItem = { ...initialBody, blocks: ownBlocks }
  return {
    ensureReady: async (signal: AbortSignal | undefined, isStale: () => boolean) => {
      throwIfSignalAborted(signal)
      if (!isStale() && candidate && skills?.pendingRefresh) {
        await waitForPromiseWithSignal(skills.pendingRefresh, signal)
        throwIfSignalAborted(signal)
      }
      return !isStale()
    },
    onRebuild: (rebuilt: AgentJournalMessageItem) => {
      candidate = parseMuseSkillCandidate(
        rebuilt,
        dispatchedBody(ownBody, rebuilt).prependedContext
      )
    },
    startParams: (sessionId: string, parts: readonly MspTurnInputPart[], effort?: string) => {
      if (candidate && skills?.pendingRefresh) {
        return null
      }
      const hit = candidate && skills?.verified?.has(candidate.selector) ? candidate : null
      sentSelector = hit?.selector
      return {
        sessionId,
        input: hit
          ? [
              {
                type: 'skill' as const,
                selector: hit.selector,
                ...(hit.args ? { arguments: hit.args } : {})
              },
              ...parts.filter((p) => p.type === 'image')
            ]
          : parts,
        ifBusy: 'queue',
        ...(hit ? { displayText: hit.displayText } : {}),
        ...(effort ? { reasoningEffort: effort } : {})
      }
    },
    trackStart: <T>(pending: Promise<T>): Promise<T> =>
      pending.catch((error: unknown) => {
        if (
          sentSelector &&
          error instanceof MspRpcError &&
          error.code === MSP_ERROR_CODES.skillNotFound
        ) {
          skills?.evictAndRefresh(sentSelector)
        }
        throw error
      })
  }
}
