import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'
import { extname } from 'node:path'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatBlock } from '#shared/native-chat/native-chat-types'
import {
  agentSessionFailureFact,
  type AgentSessionAttachmentProblem,
  type SubmissionRejectionFact
} from '#shared/agent-session/failures/agent-session-failure'
import {
  agentSessionFailureWords,
  type AgentJournalDispatchRejection
} from '#shared/agent-session/failures/agent-session-failure-words'
import { TUI_AGENT_DISPLAY_NAMES } from '#shared/agent-launch/catalog/tui-agent-display-names'
import {
  AGENT_SESSION_ATTACHMENT_MAX_BYTES,
  AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT,
  AGENT_SESSION_MESSAGE_IMAGE_MAX_TOTAL_BYTES
} from '#shared/agent-session/agent-session-attachments'
import { detectImageFileSignature } from '#shared/file-content/image-file-signature'
import { agentInlineImageMimeType } from '#shared/native-chat/input/composer/agent-inline-image-types'
import { claudeRecord } from '../journal/claude-structured-item-translation'
import { rewriteClaudeWireCommandText } from '../../command-catalog/claude-slash-command-descriptors'
import type { ClaudeSlashCommandCatalog } from '../../command-catalog/claude-slash-command-catalog'

export class ClaudeDispatchContentError extends Error {
  readonly failure: SubmissionRejectionFact

  constructor(message: string, failure: SubmissionRejectionFact) {
    super(message)
    this.name = 'ClaudeDispatchContentError'
    this.failure = failure
  }
}

function attachmentError(message: string, attachment: AgentSessionAttachmentProblem): Error {
  return new ClaudeDispatchContentError(
    message,
    agentSessionFailureFact('attachmentInvalid', { attachment })
  )
}

export function claudeDispatchRejection(
  failure: SubmissionRejectionFact
): AgentJournalDispatchRejection {
  return agentSessionFailureWords(failure, {
    surface: 'rejection',
    agentName: TUI_AGENT_DISPLAY_NAMES.claude,
    provider: 'claude'
  })
}

/** Content-build failures are local refusals or unreadable attachments, never provider failures. */
export function claudeDispatchContentRejection(error: unknown): AgentJournalDispatchRejection {
  if (error instanceof ClaudeDispatchContentError) {
    return claudeDispatchRejection(error.failure)
  }
  console.warn('[claude-dispatch] attachment could not be read:', error)
  return claudeDispatchRejection(agentSessionFailureFact('attachmentUnreadable'))
}

const MAX_REPLAY_CONTENT_KEY_BYTES = 256

type ImageBudget = {
  count: number
  localBytes: number
}

export async function readClaudeImage(
  path: string,
  maxBytes = AGENT_SESSION_ATTACHMENT_MAX_BYTES,
  openImpl: typeof open = open
): Promise<Buffer> {
  const file = await openImpl(path, 'r')
  try {
    const tooLarge = (): Error =>
      attachmentError(`Claude image must be no larger than ${maxBytes} bytes`, {
        reason: 'tooLarge',
        limit: maxBytes
      })
    const info = await file.stat()
    if (!info.isFile()) {
      throw attachmentError('Claude image must be a file', { reason: 'notAFile' })
    }
    if (info.size > maxBytes) {
      throw tooLarge()
    }
    const buffer = Buffer.allocUnsafe(info.size + 1)
    let bytesRead = 0
    while (bytesRead < buffer.length) {
      const result = await file.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead)
      if (result.bytesRead === 0) {
        break
      }
      bytesRead += result.bytesRead
    }
    // A file can grow after EOF; verify the open descriptor still matches the bytes read.
    const finalInfo = await file.stat()
    if (bytesRead > maxBytes) {
      throw tooLarge()
    }
    if (finalInfo.size !== bytesRead) {
      throw new Error('Claude image changed while it was read')
    }
    if (bytesRead === 0) {
      throw attachmentError('Claude image must be a non-empty file', { reason: 'empty' })
    }
    return buffer.subarray(0, bytesRead)
  } finally {
    await file.close()
  }
}

async function imageContent(
  block: Extract<NativeChatBlock, { type: 'image-ref' }>,
  budget: ImageBudget
): Promise<unknown> {
  budget.count += 1
  if (budget.count > AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT) {
    throw attachmentError(
      `Claude messages support at most ${AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT} images`,
      {
        reason: 'tooMany',
        limit: AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT
      }
    )
  }
  if (block.url) {
    return { type: 'image', source: { type: 'url', url: block.url } }
  }
  if (!block.path) {
    throw attachmentError('image reference has neither a path nor a URL', { reason: 'noSource' })
  }
  const data = await readClaudeImage(block.path)
  budget.localBytes += data.byteLength
  if (budget.localBytes > AGENT_SESSION_MESSAGE_IMAGE_MAX_TOTAL_BYTES) {
    throw attachmentError(
      `Claude images must total no more than ${AGENT_SESSION_MESSAGE_IMAGE_MAX_TOTAL_BYTES} bytes`,
      {
        reason: 'totalTooLarge',
        limit: AGENT_SESSION_MESSAGE_IMAGE_MAX_TOTAL_BYTES
      }
    )
  }
  const mediaType = detectImageFileSignature(data)?.mimeType ?? agentInlineImageMimeType(block.path)
  if (!mediaType) {
    throw attachmentError(`Claude does not support the image type ${extname(block.path)}`, {
      reason: 'unsupportedType'
    })
  }
  return {
    type: 'image',
    source: {
      type: 'base64',
      media_type: mediaType,
      data: data.toString('base64')
    }
  }
}

/** Claude recovers only the trailing text as a prompt; ending in an image prevents slash expansion. */
export async function claudeDispatchMessageContent(
  body: AgentJournalMessageItem
): Promise<unknown[]> {
  if (body.role !== 'user') {
    throw new ClaudeDispatchContentError(
      'Claude dispatch accepts only user messages',
      agentSessionFailureFact('hostFault')
    )
  }
  const images: unknown[] = []
  const texts: string[] = []
  const imageBudget: ImageBudget = { count: 0, localBytes: 0 }
  for (const block of body.blocks as NativeChatBlock[]) {
    if (block.type === 'text' && block.text.length > 0) {
      texts.push(block.text)
    } else if (block.type === 'image-ref') {
      images.push(await imageContent(block, imageBudget))
    }
  }
  // Claude reads only the last text block, so join text to avoid losing earlier blocks.
  const content = texts.length > 0 ? [...images, { type: 'text', text: texts.join('\n') }] : images
  if (content.length === 0) {
    throw new ClaudeDispatchContentError(
      'Claude dispatch requires text or an image',
      agentSessionFailureFact('emptyMessage')
    )
  }
  return content
}

function claudeDispatchPrompt(content: readonly unknown[]): string | null {
  const last = claudeRecord(content.at(-1))
  return last?.type === 'text' && typeof last.text === 'string' ? last.text : null
}

/** Match Claude exactly: leading whitespace prevents slash-command expansion. */
export function claudeDispatchInvokesSlashCommand(content: readonly unknown[]): boolean {
  return claudeDispatchPrompt(content)?.startsWith('/') === true
}

// Claude's rename command and its built-in `/name` alias; command names are case-sensitive.
const CLAUDE_RENAME_COMMAND = /^\/(?:rename|name)(?:\s|$)/

export function claudeDispatchRenamesSession(content: readonly unknown[]): boolean {
  return CLAUDE_RENAME_COMMAND.test(claudeDispatchPrompt(content) ?? '')
}

// Claude's /clear and its /reset and /new aliases switch session_id mid-stream; names are case-sensitive.
const CLAUDE_RESET_COMMAND = /^\/(clear|reset|new)(?:\s|$)/

/** Refuses a built-in reset; a user's command or skill of that name runs instead, so it is sent. */
export function rejectClaudeBuiltinReset(
  content: readonly unknown[],
  commands: ClaudeSlashCommandCatalog
): void {
  const name = CLAUDE_RESET_COMMAND.exec(claudeDispatchPrompt(content) ?? '')?.[1]
  if (name && !commands.hasUserCommand(name)) {
    throw new ClaudeDispatchContentError(
      'Claude chat reset commands are not available as message prompts',
      agentSessionFailureFact('commandUnavailable')
    )
  }
}

/** Rewrites normalized slash commands (e.g. MCP prompts) to the wire spelling Claude executes. */
export function withClaudeWireCommand(
  content: unknown[],
  commands: ClaudeSlashCommandCatalog
): unknown[] {
  const last = claudeRecord(content.at(-1))
  if (last?.type !== 'text' || typeof last.text !== 'string') {
    return content
  }
  const rewritten = rewriteClaudeWireCommandText(last.text, (name) => commands.wireCommand(name))
  return rewritten === last.text ? content : [...content.slice(0, -1), { ...last, text: rewritten }]
}

/** Bound waiter metadata for large images; replay uses this digest only when identity cannot match. */
export function claudeDispatchContentKey(content: readonly unknown[]): string {
  const digest = createHash('sha256')
  const summary = content
    .map((part) => {
      const record = claudeRecord(part)
      const type = typeof record?.type === 'string' ? record.type : 'unknown'
      if (type === 'text') {
        return `text:${typeof record?.text === 'string' ? record.text.length : 0}`
      }
      const source =
        typeof record?.source === 'object' && record.source !== null
          ? (record.source as Record<string, unknown>)
          : null
      if (type === 'image' && source?.type === 'base64') {
        return `image:${typeof source.media_type === 'string' ? source.media_type : ''}:${typeof source.data === 'string' ? source.data.length : 0}`
      }
      return type
    })
    .join(',')
  for (const [index, part] of content.entries()) {
    const record = claudeRecord(part)
    const type = typeof record?.type === 'string' ? record.type : 'unknown'
    digest.update(`${index}:${type}:`)
    if (type === 'text' && typeof record?.text === 'string') {
      digest.update(record.text)
      continue
    }
    const source =
      typeof record?.source === 'object' && record.source !== null
        ? (record.source as Record<string, unknown>)
        : null
    if (type === 'image' && source?.type === 'base64') {
      digest.update(typeof source.media_type === 'string' ? source.media_type : '')
      digest.update(':')
      if (typeof source.data === 'string') {
        digest.update(source.data)
      }
      continue
    }
    digest.update(JSON.stringify(part))
  }
  const key = `v1:${summary.slice(0, 128)}:${digest.digest('hex')}`
  return key.slice(0, MAX_REPLAY_CONTENT_KEY_BYTES)
}
