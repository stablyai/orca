import { createHash } from 'node:crypto'
import type { WebContents } from 'electron'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionSubscribeEvent } from '../../../shared/agent-session/agent-session-wire'
import { projectStructuredAgentSessionMessages } from '../../../shared/agent-session/view/structured-agent-session-message-projection'
import { createAgentSessionTextAppendReader } from '../../../shared/agent-session/view/live-read/agent-session-text-append'
import type { NativeChatMessage } from '../../../shared/native-chat/native-chat-types'
import { MAX_REASONING_TRANSLATION_CHARS } from '../../../shared/native-chat/reasoning-translation-limits'
import { withoutSentImagePromptMarkers } from '../../../shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { nativeChatBlocksInOwnWords } from '../../../shared/native-chat/transcript/pending-sends/native-chat-stopped-before-start'
import { deriveNativeChatRowContent } from '../../../shared/native-chat/transcript/row-content/native-chat-row-content'

type RendererSender = Pick<WebContents, 'id' | 'isDestroyed' | 'mainFrame' | 'once' | 'on'>
type ReasoningGrant = { documentToken: string; generation: number; hashes: Set<string> }
export type ReasoningDeliveryDecoder = (response: unknown) => unknown | null
type StructuredRows = {
  items: readonly AgentJournalRenderItem[]
  submissions: readonly AgentJournalSubmission[]
}

export type ReasoningAuthorization = {
  senderId: number
  documentToken: string | null
  generation: number
}

const grants = new Map<number, ReasoningGrant>()
const generations = new Map<number, number>()
const cleanupRegistered = new WeakSet<object>()

export function reasoningDocumentToken(frame: unknown): string | null {
  if (!frame || typeof frame !== 'object') {
    return null
  }
  try {
    if (!('frameToken' in frame)) {
      return null
    }
    const token = frame.frameToken
    return typeof token === 'string' && token.length > 0 ? token : null
  } catch {
    return null
  }
}

function currentGeneration(senderId: number): number {
  return generations.get(senderId) ?? 0
}

export function reasoningTranslationAuthorizationGeneration(senderId: number): number {
  return currentGeneration(senderId)
}

export function captureReasoningAuthorization(
  senderId: number,
  frame: unknown
): ReasoningAuthorization {
  return {
    senderId,
    documentToken: reasoningDocumentToken(frame),
    generation: reasoningTranslationAuthorizationGeneration(senderId)
  }
}

function digest(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function isReasoningMessage(value: unknown): value is NativeChatMessage {
  if (!value || typeof value !== 'object') {
    return false
  }
  if (!('role' in value) || value.role !== 'reasoning') {
    return false
  }
  if (!('blocks' in value) || !Array.isArray(value.blocks)) {
    return false
  }
  return true
}

function registerSenderCleanup(sender: RendererSender): void {
  if (cleanupRegistered.has(sender)) {
    return
  }
  cleanupRegistered.add(sender)
  const clear = () => clearReasoningTranslationAuthorizations(sender.id)
  try {
    sender.once?.('destroyed', clear)
    sender.on?.('did-navigate', clear)
    sender.on?.('did-fail-load', clear)
    sender.on?.('dom-ready', clear)
    sender.on?.('render-process-gone', clear)
  } catch {
    // A sender that exposes no event API still keeps grants keyed to its document token.
  }
}

function grantReasoning(grant: ReasoningGrant, message: unknown): void {
  if (!isReasoningMessage(message)) {
    return
  }
  try {
    const markdown = deriveNativeChatRowContent(
      nativeChatBlocksInOwnWords(withoutSentImagePromptMarkers(message))
    ).markdown
    if (markdown.trim() && markdown.length <= MAX_REASONING_TRANSLATION_CHARS) {
      grant.hashes.add(digest(markdown))
    }
  } catch {
    // Malformed provider blocks fail closed for translation without blocking transcript delivery.
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function readStructuredRows(value: unknown): StructuredRows | null {
  if (!isRecord(value) || !Array.isArray(value.items)) {
    return null
  }
  const submissions = Array.isArray(value.submissions) ? value.submissions : []
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtime responses carry journal render items validated by the RPC contract.
    items: value.items as readonly AgentJournalRenderItem[],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtime responses carry journal submissions validated by the RPC contract.
    submissions: submissions as readonly AgentJournalSubmission[]
  }
}

function structuredRowsForResponse(method: string, result: unknown): StructuredRows[] {
  if (!isRecord(result)) {
    return []
  }
  if (method === 'agentSession.history') {
    const page = readStructuredRows(result.page)
    return page ? [page] : []
  }
  if (method !== 'agentSession.subscribe') {
    return []
  }
  if (result.type === 'snapshot' || result.type === 'reset') {
    const page = readStructuredRows(result.page)
    return page ? [page] : []
  }
  if (result.type === 'batch') {
    const batch = readStructuredRows(result.batch)
    return batch ? [batch] : []
  }
  return []
}

function authorizeStructuredRows(
  sender: RendererSender,
  documentToken: string | null,
  rows: StructuredRows,
  expectedGeneration?: number
): void {
  try {
    const messages = projectStructuredAgentSessionMessages(rows.items, [], rows.submissions)
    authorizeReasoningMessagesForSender(sender, documentToken, { messages }, expectedGeneration)
  } catch {
    // Malformed structured rows fail closed for translation without blocking delivery.
  }
}

export function createReasoningDeliveryDecoder(method: string): ReasoningDeliveryDecoder | null {
  if (method !== 'agentSession.subscribe') {
    return null
  }
  const read = createAgentSessionTextAppendReader({})
  return (response) => {
    if (!isRecord(response) || response.ok !== true || !('result' in response)) {
      return response
    }
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: subscribe responses carry an AgentSessionSubscribeEvent.
      const decoded = read(response.result as AgentSessionSubscribeEvent)
      return decoded ? { ...response, result: decoded } : null
    } catch {
      return null
    }
  }
}

export function authorizeReasoningMessagesForSender(
  sender: RendererSender,
  documentToken: string | null,
  payload: unknown,
  expectedGeneration?: number
): void {
  try {
    if (!documentToken || sender.isDestroyed()) {
      return
    }
    if (reasoningDocumentToken(sender.mainFrame) !== documentToken) {
      return
    }
    const generation = currentGeneration(sender.id)
    if (expectedGeneration !== undefined && expectedGeneration !== generation) {
      return
    }
    if (
      !payload ||
      typeof payload !== 'object' ||
      !('messages' in payload) ||
      !Array.isArray(payload.messages)
    ) {
      return
    }
    const messages = payload.messages
    let grant = grants.get(sender.id)
    if (!grant || grant.documentToken !== documentToken || grant.generation !== generation) {
      grant = { documentToken, generation, hashes: new Set() }
      grants.set(sender.id, grant)
    }
    registerSenderCleanup(sender)
    for (const message of messages) {
      grantReasoning(grant, message)
    }
  } catch {
    // Authorization never blocks transcript delivery.
  }
}

export function authorizeNativeChatResponse(
  sender: RendererSender,
  documentToken: string | null,
  method: string,
  response: unknown,
  expectedGeneration?: number
): void {
  try {
    if (
      !response ||
      typeof response !== 'object' ||
      !('ok' in response) ||
      response.ok !== true ||
      !('result' in response)
    ) {
      return
    }
    if (method === 'nativeChat.readSession' || method === 'nativeChat.subscribe') {
      authorizeReasoningMessagesForSender(
        sender,
        documentToken,
        response.result,
        expectedGeneration
      )
      return
    }
    for (const rows of structuredRowsForResponse(method, response.result)) {
      authorizeStructuredRows(sender, documentToken, rows, expectedGeneration)
    }
  } catch {
    // Authorization never blocks runtime transcript delivery.
  }
}

export function authorizeReasoningWithToken(
  sender: RendererSender,
  authorization: ReasoningAuthorization,
  payload: unknown
): void {
  authorizeReasoningMessagesForSender(
    sender,
    authorization.documentToken,
    payload,
    authorization.generation
  )
}

export function isReasoningTranslationAuthorized(
  senderId: number,
  documentToken: string | null,
  text: string
): boolean {
  if (!documentToken) {
    return false
  }
  const grant = grants.get(senderId)
  return Boolean(
    grant &&
    grant.documentToken === documentToken &&
    grant.generation === currentGeneration(senderId) &&
    grant.hashes.has(digest(text))
  )
}

export function isReasoningTextAuthorized(
  authorization: ReasoningAuthorization,
  text: string
): boolean {
  return isReasoningTranslationAuthorized(authorization.senderId, authorization.documentToken, text)
}

export function reasoningTranslationText(value: unknown): string | null {
  if (!value || typeof value !== 'object' || !('text' in value) || typeof value.text !== 'string') {
    return null
  }
  return value.text
}

export function isReasoningTranslationRequestAuthorized(
  senderId: number,
  frame: unknown,
  args: unknown
): boolean {
  const text = reasoningTranslationText(args)
  return Boolean(
    text && isReasoningTextAuthorized(captureReasoningAuthorization(senderId, frame), text)
  )
}

export function clearReasoningTranslationAuthorizations(senderId: number): void {
  generations.set(senderId, currentGeneration(senderId) + 1)
  grants.delete(senderId)
}
