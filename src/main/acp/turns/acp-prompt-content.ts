import { acpCommandName } from '../../../shared/agent-session/requests/acp-command-text'
import { isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  agentSessionFailureFact,
  type AgentSessionAttachmentProblem,
  type SubmissionRejectionFact
} from '../../../shared/agent-session/failures/agent-session-failure'
import {
  agentSessionFailureWords,
  type AgentJournalDispatchRejection
} from '../../../shared/agent-session/failures/agent-session-failure-words'
import { formatNativeChatFileReference } from '../../../shared/native-chat/input/composer/agent-image-paste'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  agentInlineImageMimeType,
  isAgentInlineImageMimeType
} from '../../../shared/native-chat/input/composer/agent-inline-image-types'
import { detectImageFileSignature } from '#shared/file-content/image-file-signature'
import type { NativeChatImageRefBlock } from '../../../shared/native-chat/native-chat-types'
import {
  NodeFileReadTooLargeError,
  readNodeFileWithinLimit
} from '../../../shared/file-content/node-bounded-file-reader'
import type { AgentSessionPrependedContext } from '../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import { isAcpWithheldCommand } from '../options/acp-session-slash-command'
import { ACP_MAX_LINE_BYTES } from '../transport/acp-peer-limits'
import { acpAgentName } from '../session/acp-structured-agent-definitions'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import { acpSessionAcceptsImages } from '../protocol/acp-image-capability'
import type { ContentBlock } from '../generated/acp-protocol.generated'
import { acpFileMentionLinks } from './acp-file-mention-links'
import type { AcpStructuredOptions } from '../options/acp-structured-options'

// Reserve space for the JSON-RPC envelope around the prompt blocks.
const ACP_PROMPT_LINE_BUDGET = ACP_MAX_LINE_BYTES - 64 * 1024
// Budget raw images for base64's 4:3 expansion and leave room for text.
const ACP_PROMPT_TOTAL_IMAGE_MAX_BYTES = Math.floor((ACP_PROMPT_LINE_BUDGET * 3) / 4) - 1024 * 1024
// OpenCode 2 fails the turn for any image or linked file over 20 MiB.
const ACP_PROMPT_PER_ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024
const MAX_IMAGE_COUNT = 20
const READ_TIMEOUT_MS = 15_000

/** A local dispatch refusal, distinct from an agent rejection. */
export class AcpPromptContentError extends Error {
  constructor(readonly failure: SubmissionRejectionFact) {
    super(`ACP prompt refused: ${failure.kind}`)
    this.name = 'AcpPromptContentError'
  }
}

function attachmentProblem(attachment: AgentSessionAttachmentProblem): AcpPromptContentError {
  return new AcpPromptContentError(agentSessionFailureFact('attachmentInvalid', { attachment }))
}

function hostImagePath(block: NativeChatImageRefBlock): string | null {
  let path = block.path
  if (!path && block.url?.startsWith('file:')) {
    try {
      path = fileURLToPath(block.url)
    } catch {
      return null
    }
  }
  return path && isAbsolute(path) ? path : null
}

async function imageBlock(
  block: NativeChatImageRefBlock,
  remainingBytes: number,
  signal: AbortSignal
): Promise<{ block: ContentBlock; bytes: number }> {
  if (block.url?.startsWith('data:')) {
    const match = /^data:(image\/[a-z]+);base64,([A-Za-z0-9+/]*={0,2})$/.exec(block.url)
    if (!match || !isAgentInlineImageMimeType(match[1]) || match[2].length % 4 !== 0) {
      throw attachmentProblem({ reason: 'unsupportedType' })
    }
    const bytes = Buffer.byteLength(match[2], 'base64')
    if (bytes === 0) {
      throw attachmentProblem({ reason: 'empty' })
    }
    if (bytes > ACP_PROMPT_PER_ATTACHMENT_MAX_BYTES) {
      throw attachmentProblem({ reason: 'tooLarge', limit: ACP_PROMPT_PER_ATTACHMENT_MAX_BYTES })
    }
    if (bytes > remainingBytes) {
      throw attachmentProblem({ reason: 'totalTooLarge', limit: ACP_PROMPT_TOTAL_IMAGE_MAX_BYTES })
    }
    const detected = detectImageFileSignature(Buffer.from(match[2].slice(0, 24), 'base64'))
    return {
      block: { type: 'image', mimeType: detected?.mimeType ?? match[1], data: match[2] },
      bytes
    }
  }
  const path = hostImagePath(block)
  if (!path) {
    throw attachmentProblem({ reason: 'noSource' })
  }
  const extensionMimeType = agentInlineImageMimeType(path)
  const fallback = {
    block: { type: 'text' as const, text: formatNativeChatFileReference(path) },
    bytes: 0
  }
  const maxBytes = Math.min(remainingBytes, ACP_PROMPT_PER_ATTACHMENT_MAX_BYTES)
  if (!extensionMimeType || maxBytes <= 0) {
    return fallback
  }
  let data: Buffer
  try {
    data = (await readNodeFileWithinLimit(path, maxBytes, { regularFileOnly: true, signal })).buffer
  } catch (error) {
    if (
      error instanceof NodeFileReadTooLargeError ||
      (signal.aborted && error === signal.reason) ||
      (error instanceof Error &&
        (error.message === 'Expected a regular file' ||
          ('errno' in error &&
            typeof error.errno === 'number' &&
            'syscall' in error &&
            typeof error.syscall === 'string')))
    ) {
      return fallback
    }
    throw error
  }
  if (data.byteLength === 0) {
    return fallback
  }
  const mimeType = detectImageFileSignature(data)?.mimeType ?? extensionMimeType
  return { block: { type: 'image', mimeType, data: data.toString('base64') }, bytes: data.length }
}

/** The person's own text, without the context Orca prepended ahead of it. */
function ownMentionTexts(
  blocks: AgentJournalMessageItem['blocks'],
  prependedContext: AgentSessionPrependedContext | undefined
): string[] {
  const leading = prependedContext && 'blocks' in prependedContext ? prependedContext.blocks : 0
  const merged =
    prependedContext && 'textChars' in prependedContext ? prependedContext.textChars : 0
  return blocks
    .slice(leading)
    .flatMap((block, index) =>
      block.type === 'text'
        ? [index === 0 && merged > 0 ? block.text.slice(merged) : block.text]
        : []
    )
}

/** `mentionRoot` links each `@path` there, for agents that read only linked files. */
export async function acpPromptBlocks(
  body: AgentJournalMessageItem,
  acceptsImages: boolean,
  mentionRoot?: string,
  mentionTexts?: readonly string[]
): Promise<ContentBlock[]> {
  // Reserve later text and file references before allocating image capacity.
  const blocks: ContentBlock[] = body.blocks.map((block) => {
    if (block.type === 'text') {
      return { type: 'text', text: block.text }
    }
    const path = block.type === 'image-ref' ? hostImagePath(block) : null
    return { type: 'text', text: path ? formatNativeChatFileReference(path) : '' }
  })
  if (mentionRoot !== undefined) {
    const texts =
      mentionTexts ?? body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
    blocks.push(
      ...(await acpFileMentionLinks(texts, mentionRoot, ACP_PROMPT_PER_ATTACHMENT_MAX_BYTES))
    )
  }
  const blockBytes = (block: ContentBlock): number => Buffer.byteLength(JSON.stringify(block))
  let encodedBytes =
    2 + Math.max(0, blocks.length - 1) + blocks.reduce((n, b) => n + blockBytes(b), 0)
  const signal = AbortSignal.timeout(READ_TIMEOUT_MS)
  let imageCount = 0
  let imageBytes = 0
  for (const [index, block] of body.blocks.entries()) {
    if (block.type === 'text') {
      continue
    }
    if (block.type !== 'image-ref') {
      throw attachmentProblem({ reason: 'unsupportedType' })
    }
    if (!acceptsImages) {
      const path = hostImagePath(block)
      if (!path) {
        throw attachmentProblem({ reason: 'unsupportedType' })
      }
      continue
    }
    const inline = block.url?.startsWith('data:')
    if (inline && imageCount >= MAX_IMAGE_COUNT) {
      throw attachmentProblem({ reason: 'tooMany', limit: MAX_IMAGE_COUNT })
    }
    const previousBytes = blockBytes(blocks[index]!)
    // Budget for the longest inline image MIME type (image/jpeg, image/webp) in case the file header differs from its extension.
    const overhead = blockBytes({ type: 'image', mimeType: 'image/jpeg', data: '' })
    const encodedCapacity =
      encodedBytes > ACP_PROMPT_LINE_BUDGET
        ? 0
        : 3 * Math.floor((ACP_PROMPT_LINE_BUDGET - encodedBytes + previousBytes - overhead) / 4)
    const remainingBytes = inline
      ? ACP_PROMPT_TOTAL_IMAGE_MAX_BYTES - imageBytes
      : imageCount >= MAX_IMAGE_COUNT
        ? 0
        : Math.min(ACP_PROMPT_TOTAL_IMAGE_MAX_BYTES - imageBytes, encodedCapacity)
    const image = await imageBlock(block, remainingBytes, signal)
    if (image.block.type === 'image') {
      imageCount += 1
    }
    imageBytes += image.bytes
    blocks[index] = image.block
    encodedBytes += blockBytes(image.block) - previousBytes
  }
  if (imageCount > 0 && encodedBytes > ACP_PROMPT_LINE_BUDGET) {
    throw attachmentProblem({ reason: 'totalTooLarge', limit: ACP_PROMPT_TOTAL_IMAGE_MAX_BYTES })
  }
  return blocks
}

/** `text` with the parts of `quoted` (spans of the message's words) it holds escaped; `offset` is
 *  where `text` starts in those words. */
function escapeQuoted(
  text: string,
  offset: number,
  quoted: NonNullable<AgentJournalMessageItem['quoted']>,
  escape: (text: string) => string
): string {
  let escaped = ''
  let at = 0
  for (const [start, end] of quoted) {
    const from = Math.max(start - offset, at)
    const to = Math.min(end - offset, text.length)
    if (from < to) {
      escaped += text.slice(at, from) + escape(text.slice(from, to))
      at = to
    }
  }
  return escaped + text.slice(at)
}

function withEscapedCommands(
  body: AgentJournalMessageItem,
  context: AgentSessionPrependedContext | undefined,
  escape: ((text: string) => string) | undefined
): AgentJournalMessageItem {
  if (!escape || (!context && !body.quoted?.length)) {
    return body
  }
  const quoted = body.quoted ?? []
  if (context && 'textChars' in context) {
    const [merged, ...rest] = body.blocks
    if (merged?.type !== 'text') {
      return body
    }
    const words = merged.text.slice(context.textChars)
    const text =
      escape(merged.text.slice(0, context.textChars)) + escapeQuoted(words, 0, quoted, escape)
    return { ...body, blocks: [{ ...merged, text }, ...rest] }
  }
  const lead = context?.blocks ?? 0
  // Each of the person's text blocks starts where `messageWords` puts it: empty ones are skipped and
  // the rest joined by a line break.
  let offset = 0
  const blocks = body.blocks.map((block, index) => {
    if (block.type !== 'text' || (index >= lead && !block.text)) {
      return block
    }
    if (index < lead) {
      return { ...block, text: escape(block.text) }
    }
    const text = escapeQuoted(block.text, offset, quoted, escape)
    offset += block.text.length + 1
    return { ...block, text }
  })
  return { ...body, blocks }
}

/** Ends each text block that another follows: Orca's leading context blocks with a paragraph
 *  break, as one merged block has it, and the rest with the line break the journal joins them by. */
function separatedTextBlocks(blocks: ContentBlock[], contextBlocks: number): ContentBlock[] {
  const lastText = blocks.findLastIndex((block) => block.type === 'text')
  return blocks.map((block, index) =>
    block.type === 'text' && index < lastText
      ? { ...block, text: `${block.text}${index < contextBlocks ? '\n\n' : '\n'}` }
      : block
  )
}

export async function acpDispatchPrompt(
  body: AgentJournalMessageItem,
  session: {
    spec: Pick<AcpLaunchSpec, 'agent' | 'dialect'>
    connection: Pick<AcpStructuredConnection, 'initialize'>
    options?: Pick<AcpStructuredOptions, 'hasDshGoalTransport' | 'readCommands'>
    cwd: string
  },
  prependedContext?: AgentSessionPrependedContext
): Promise<ContentBlock[] | AgentJournalDispatchRejection> {
  if (session.spec.agent === 'dsh' && !body.from && !body.quoted?.length && !body.origin) {
    const own = ownMentionTexts(body.blocks, prependedContext)
    const text = own[0]?.trim()
    if (own.length === 1 && text && /^\/goal(?:\s|$)/u.test(text)) {
      const textOnly = body.blocks.every((block) => block.type === 'text')
      if (textOnly && session.options?.hasDshGoalTransport) {
        return [{ type: 'text', text, _meta: { orcaDshGoal: true } }]
      }
      const nativeGoal =
        !session.options?.hasDshGoalTransport &&
        session.options
          ?.readCommands()
          ?.some((row) => row.name === 'goal' && row.kind === 'command')
      if (!nativeGoal) {
        return agentSessionFailureWords(agentSessionFailureFact('commandUnavailable'), {
          surface: 'rejection',
          agentName: acpAgentName('dsh')
        })
      }
      if (textOnly) {
        return [{ type: 'text', text }]
      }
    }
  }
  const command = acpCommandName(body)
  if (command && isAcpWithheldCommand(session.spec.dialect, command)) {
    return agentSessionFailureWords(agentSessionFailureFact('commandUnavailable'), {
      surface: 'rejection',
      agentName: acpAgentName(session.spec.agent)
    })
  }
  try {
    const blocks = await acpPromptBlocks(
      withEscapedCommands(body, prependedContext, session.spec.dialect.escapeContextCommands),
      await acpSessionAcceptsImages(session),
      session.spec.dialect.linksFileMentions ? session.cwd : undefined,
      prependedContext ? ownMentionTexts(body.blocks, prependedContext) : undefined
    )
    return session.spec.dialect.gluesTextBlocks
      ? separatedTextBlocks(
          blocks,
          prependedContext && 'blocks' in prependedContext ? prependedContext.blocks : 0
        )
      : blocks
  } catch (error) {
    if (error instanceof AcpPromptContentError) {
      return agentSessionFailureWords(error.failure, {
        surface: 'rejection',
        agentName: acpAgentName(session.spec.agent)
      })
    }
    throw error
  }
}
