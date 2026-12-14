import { isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  NodeFileReadTooLargeError,
  readNodeFileWithinLimit
} from '../../../shared/file-content/node-bounded-file-reader'
import { agentInlineImageMimeType } from '../../../shared/native-chat/input/composer/agent-inline-image-types'
import { isChatOnlyTuiAgent } from '../../../shared/agent-launch/catalog/tui-agent-selection'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { attachedFilesInText } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { ContentBlock } from '../generated/acp-protocol.generated'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import { agentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import {
  ACP_PROMPT_LINE_BUDGET,
  ACP_PROMPT_PER_ATTACHMENT_MAX_BYTES,
  ACP_PROMPT_TOTAL_IMAGE_MAX_BYTES,
  AcpPromptContentError,
  attachmentProblem
} from './acp-prompt-limits'

/** Agents that cannot read the host's disk get attached files' contents, if they take resources. */
export async function acpSessionEmbedsFiles(session: {
  spec: Pick<AcpLaunchSpec, 'agent'>
  connection: Pick<AcpStructuredConnection, 'initialize'>
}): Promise<boolean> {
  return (
    isChatOnlyTuiAgent(session.spec.agent) &&
    (await session.connection.initialize()).agentCapabilities?.promptCapabilities
      ?.embeddedContext === true
  )
}

export type AcpAttachedFileProblem =
  | { reason: 'tooLarge'; limit: number }
  | { reason: 'totalTooLarge' }
  | { reason: 'unreadable' }

export class AcpAttachedFileError extends Error {
  constructor(readonly problem: AcpAttachedFileProblem) {
    super(`ACP attached file refused: ${problem.reason}`)
    this.name = 'AcpAttachedFileError'
  }
}

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

/** Valid UTF-8 without NUL bytes travels as text; anything else as a base64 blob. */
function resourceContents(path: string, data: Buffer): ContentBlock {
  const uri = pathToFileURL(path).href
  const mimeType = agentInlineImageMimeType(path)
  let text: string | null = null
  if (!data.includes(0)) {
    try {
      text = utf8.decode(data)
    } catch {
      text = null
    }
  }
  return {
    type: 'resource',
    resource:
      text !== null
        ? { uri, text, ...(mimeType ? { mimeType } : {}) }
        : { uri, blob: data.toString('base64'), ...(mimeType ? { mimeType } : {}) }
  }
}

/** Embeds each file the user attached that the message still shows by `@path`. Throws when one is
 *  unreadable, over `perFileMaxBytes`, or would push the prompt past `remainingBytes`. */
export async function acpAttachedFileResources(
  body: AgentJournalMessageItem,
  limits: { perFileMaxBytes: number; remainingBytes: number },
  signal: AbortSignal
): Promise<ContentBlock[]> {
  const text = body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
  const blocks: ContentBlock[] = []
  let remaining = limits.remainingBytes
  for (const path of attachedFilesInText(text.join('\n'), body.files ?? [])) {
    if (!isAbsolute(path)) {
      throw new AcpAttachedFileError({ reason: 'unreadable' })
    }
    let data: Buffer
    try {
      data = (
        await readNodeFileWithinLimit(path, limits.perFileMaxBytes, {
          regularFileOnly: true,
          signal
        })
      ).buffer
    } catch (error) {
      throw new AcpAttachedFileError(
        error instanceof NodeFileReadTooLargeError
          ? { reason: 'tooLarge', limit: limits.perFileMaxBytes }
          : { reason: 'unreadable' }
      )
    }
    const block = resourceContents(path, data)
    // One comma joins it to the blocks before it.
    remaining -= Buffer.byteLength(JSON.stringify(block)) + 1
    if (remaining < 0) {
      throw new AcpAttachedFileError({ reason: 'totalTooLarge' })
    }
    blocks.push(block)
  }
  return blocks
}

/** The attached files' resources in what is left of the prompt's budget, refused as the prompt is. */
export async function acpAttachedFileBlocks(
  body: AgentJournalMessageItem,
  encodedBytes: number,
  signal: AbortSignal
): Promise<ContentBlock[]> {
  try {
    return await acpAttachedFileResources(
      body,
      {
        perFileMaxBytes: ACP_PROMPT_PER_ATTACHMENT_MAX_BYTES,
        remainingBytes: ACP_PROMPT_LINE_BUDGET - encodedBytes
      },
      signal
    )
  } catch (error) {
    if (!(error instanceof AcpAttachedFileError)) {
      throw error
    }
    const { problem } = error
    throw problem.reason === 'unreadable'
      ? new AcpPromptContentError(agentSessionFailureFact('attachmentUnreadable'))
      : attachmentProblem(
          problem.reason === 'tooLarge'
            ? { reason: 'tooLarge', limit: problem.limit, subject: 'file' }
            : { reason: 'totalTooLarge', limit: ACP_PROMPT_TOTAL_IMAGE_MAX_BYTES, subject: 'file' }
        )
  }
}
