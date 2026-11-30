import { isAbsolute, join, relative, sep } from 'node:path'
import {
  AGENT_SESSION_ATTACHMENTS_DIR_NAME,
  sanitizeAgentSessionAttachmentName
} from '../../../shared/agent-session/agent-session-attachments'
import type { AgentSessionExpiredAttachment } from '../../../shared/agent-session/failures/agent-session-expired-attachments'
import type {
  AgentJournalMessageItem,
  AgentJournalToolCallItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'

/** Items that can name store uploads: messages, and tool calls through the images they returned. */
export type AgentSessionAttachmentReferrer = AgentJournalMessageItem | AgentJournalToolCallItem

type ReferenceBlock = AgentJournalMessageItem['blocks'][number]

function referenceBlocks(body: AgentSessionAttachmentReferrer): readonly ReferenceBlock[] {
  return body.kind === 'message'
    ? body.blocks
    : (body.outputImagePaths ?? []).map((path): ReferenceBlock => ({ type: 'image-ref', path }))
}

export const AGENT_SESSION_ATTACHMENT_PART_FILE = '.upload.part'

const UPLOAD_ID_SOURCE = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const UPLOAD_ID = new RegExp(`^${UPLOAD_ID_SOURCE}$`)

export function agentSessionAttachmentStoreRoot(stateDirectory: string): string {
  return join(stateDirectory, AGENT_SESSION_ATTACHMENTS_DIR_NAME)
}

export function isAgentSessionAttachmentUploadId(value: string): boolean {
  return UPLOAD_ID.test(value)
}

/** Accept only committed files directly inside this store's upload directories. */
export function parseAgentSessionAttachmentStorePath(
  root: string,
  filePath: string
): { uploadId: string; name: string } | null {
  if (!isAbsolute(filePath)) {
    return null
  }
  const inside = relative(root, filePath)
  const segments = inside.split(sep)
  const [uploadId, name] = segments
  if (
    inside === '' ||
    isAbsolute(inside) ||
    segments.length !== 2 ||
    !uploadId ||
    !name ||
    !isAgentSessionAttachmentUploadId(uploadId) ||
    name === AGENT_SESSION_ATTACHMENT_PART_FILE
  ) {
    return null
  }
  return { uploadId, name }
}

// Reject store-root matches embedded inside longer paths.
const PATH_CHARACTER = /[\w.~\\/-]/

function normalizedRoot(root: string, platform: NodeJS.Platform): string {
  const forward = root.replace(/\\/g, '/')
  return platform === 'win32' ? forward.toLowerCase() : forward
}

type OriginalAttachmentReference = {
  uploadId: string
  block: ReferenceBlock
  text: string
  rootStart: number
  idEnd: number
  prepared?: false
}

type AttachmentReference = OriginalAttachmentReference | { uploadId: string; prepared: true }

/** Match exact decoded store roots; quoting/spaces cannot hide references and Windows accepts either separator. */
function* attachmentReferences(
  root: string,
  body: AgentSessionAttachmentReferrer,
  platform: NodeJS.Platform
): Generator<AttachmentReference> {
  const ownRoot = normalizedRoot(root, platform)
  const pattern = new RegExp(
    `${AGENT_SESSION_ATTACHMENTS_DIR_NAME}[\\\\/](${UPLOAD_ID_SOURCE})(?![0-9a-z-])`,
    platform === 'win32' ? 'gi' : 'g'
  )
  for (const block of referenceBlocks(body)) {
    if (block.type === 'image-ref' && block.preparedPath) {
      const path = block.preparedPath
      const prepared = parseAgentSessionAttachmentStorePath(root, path)
      if (prepared) {
        yield { uploadId: prepared.uploadId, prepared: true }
      }
    }
    const text =
      block.type === 'text' ? block.text : block.type === 'image-ref' ? block.path : undefined
    if (!text) {
      continue
    }
    for (const match of text.matchAll(pattern)) {
      const rootEnd = match.index + AGENT_SESSION_ATTACHMENTS_DIR_NAME.length
      const rootStart = rootEnd - root.length
      const uploadId = match[1]?.toLowerCase()
      if (
        uploadId &&
        rootStart >= 0 &&
        !PATH_CHARACTER.test(text.charAt(rootStart - 1)) &&
        normalizedRoot(text.slice(rootStart, rootEnd), platform) === ownRoot
      ) {
        yield { uploadId, block, text, rootStart, idEnd: match.index + match[0].length }
      }
    }
  }
}

export function agentSessionAttachmentReferences(
  root: string,
  body: AgentSessionAttachmentReferrer,
  platform: NodeJS.Platform = process.platform
): Set<string> {
  const { original, prepared } = agentSessionAttachmentReferenceGroups(root, body, platform)
  return prepared.size === 0 ? original : new Set([...original, ...prepared])
}

export function agentSessionAttachmentReferenceGroups(
  root: string,
  body: AgentSessionAttachmentReferrer,
  platform: NodeJS.Platform = process.platform
): { original: Set<string>; prepared: Set<string> } {
  const original = new Set<string>()
  const prepared = new Set<string>()
  for (const reference of attachmentReferences(root, body, platform)) {
    const group = reference.prepared ? prepared : original
    group.add(reference.uploadId)
  }
  return { original, prepared }
}

/** Claim only the remaining uploads when an older outbox entry refers to files already lost. */
export function agentSessionAttachmentClaimWithoutUploads(
  root: string,
  body: AgentJournalMessageItem,
  excluded: ReadonlySet<string>
): AgentJournalMessageItem {
  const kept = new Map<string, string>()
  for (const reference of attachmentReferences(root, body, process.platform)) {
    const { uploadId } = reference
    if (!excluded.has(uploadId)) {
      kept.set(
        uploadId,
        reference.prepared
          ? join(root, uploadId)
          : reference.text.slice(reference.rootStart, reference.idEnd)
      )
    }
  }
  return { ...body, blocks: [...kept.values()].map((text) => ({ type: 'text' as const, text })) }
}

/** An image block is the whole path; a text reference ends at its quote, or at whitespace because only paths without any go unquoted. */
function referencedFileName({
  block,
  text,
  rootStart,
  idEnd
}: OriginalAttachmentReference): string | null {
  if (!/[\\/]/.test(text.charAt(idEnd))) {
    return null
  }
  const rest = text.slice(idEnd + 1)
  const opening = text.charAt(rootStart - 1)
  const end =
    block.type === 'image-ref'
      ? -1
      : opening === '"' || opening === "'"
        ? rest.indexOf(opening)
        : rest.search(/\s/)
  const name = (end === -1 ? rest : rest.slice(0, end)).split(/[\\/]/)[0]
  return name ? sanitizeAgentSessionAttachmentName(name) : null
}

/** Each listed upload with the file name the message gave it, or its id when it gave none, since an expired upload has nothing left on disk to read one from. */
export function agentSessionAttachmentReferenceNames(
  root: string,
  body: AgentSessionAttachmentReferrer,
  uploadIds: readonly string[],
  platform: NodeJS.Platform = process.platform
): AgentSessionExpiredAttachment[] {
  const names = new Map<string, string>()
  for (const reference of attachmentReferences(root, body, platform)) {
    if (!reference.prepared && !names.has(reference.uploadId)) {
      const name = referencedFileName(reference)
      if (name) {
        names.set(reference.uploadId, name)
      }
    }
  }
  return uploadIds.map((uploadId) => ({ uploadId, name: names.get(uploadId) ?? uploadId }))
}
