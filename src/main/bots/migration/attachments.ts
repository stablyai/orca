import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { detectImageFileSignature } from '#shared/file-content/image-file-signature'
import { openAuthorizedDocPreviewTarget } from '#shared/document-preview/doc-preview-file-access'
import { sanitizeAgentSessionAttachmentName } from '#shared/agent-session/agent-session-attachments'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import {
  agentSessionAttachmentReferences,
  agentSessionAttachmentReferenceNames
} from '../../native-chat/agent-session-attachments/agent-session-attachment-references'
import {
  getAgentSessionAttachmentStore,
  getAgentSessionAttachmentClaimer
} from '../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { portableFile, portableText, type MigrationBundle } from './migration-bundle'

type Message = MigrationBundle['chats'][number]['messages'][number]
type Attachment = NonNullable<Message['attachments']>[number]

function digest(bytes: Buffer) {
  return createHash('sha256').update(bytes).digest('hex')
}

export function attachmentBytes(file: Attachment) {
  const bytes = Buffer.from(file.base64, 'base64')
  if (
    file.name !== sanitizeAgentSessionAttachmentName(file.name) ||
    !portableFile(`memory/${file.name}`) ||
    file.base64 !== bytes.toString('base64') ||
    file.digest !== digest(bytes)
  ) {
    throw new Error('Invalid migration attachment.')
  }
  const ext = extname(file.name)
    .toLowerCase()
    .slice(1)
    .replace(/^jpeg$/, 'jpg')
  if (['txt', 'md', 'csv', 'json', 'log'].includes(ext)) {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    if (text.includes('\0') || portableText(text) !== text) {
      throw new Error('Attachment contains private text.')
    }
    return { bytes, image: false }
  }
  if (detectImageFileSignature(bytes)?.extension !== ext) {
    throw new Error('Unsupported attachment format.')
  }
  return { bytes, image: true }
}

export async function exportAttachments(
  sessionId: string,
  item: AgentJournalRenderItem,
  remaining: number
) {
  const store = getAgentSessionAttachmentStore()
  const { body } = item
  if (
    !store ||
    !(
      body.kind === 'message' ||
      body.kind === 'question' ||
      body.kind === 'status' ||
      body.kind === 'tool-call'
    )
  ) {
    return []
  }
  const uploads = [...agentSessionAttachmentReferences(store.rootDir, body)]
  const files: Attachment[] = []
  for (const { uploadId, name } of agentSessionAttachmentReferenceNames(
    store.rootDir,
    body,
    uploads
  )) {
    if (!(await store.uploadClaims(uploadId)).includes(sessionId)) {
      throw new Error('Cannot verify attachment ownership.')
    }
    const file = join(store.rootDir, uploadId, name)
    await store.whenWritten(file)
    const root = await realpath(store.rootDir)
    if ((await realpath(file)) !== join(root, uploadId, name) || !(await lstat(file)).isFile()) {
      throw new Error('Linked attachment.')
    }
    const { handle, canonicalTarget } = await openAuthorizedDocPreviewTarget({
      boundaryPath: store.rootDir,
      entryPath: file,
      targetPath: file,
      implicitRootPath: null,
      authorizedRootPaths: []
    })
    try {
      const before = await handle.stat()
      if (
        canonicalTarget !== join(root, uploadId, name) ||
        before.nlink !== 1 ||
        !before.isFile() ||
        before.size > remaining
      ) {
        throw new Error('Unsafe or oversized attachment.')
      }
      const bytes = Buffer.alloc(before.size)
      let offset = 0
      while (offset < bytes.length) {
        const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset)
        if (!bytesRead) {
          throw new Error('Attachment shortened.')
        }
        offset += bytesRead
      }
      if ((await handle.stat()).ctimeMs !== before.ctimeMs) {
        throw new Error('Attachment changed during migration.')
      }
      const entry = { name, base64: bytes.toString('base64'), digest: digest(bytes) }
      attachmentBytes(entry)
      files.push(entry)
      remaining -= entry.base64.length
    } finally {
      await handle.close()
    }
  }
  return files
}

export async function restoreAttachments(
  sessionId: string,
  body: AgentJournalMessageItem,
  files: Message['attachments']
) {
  if (!files?.length) {
    return
  }
  const store = getAgentSessionAttachmentStore()
  const claim = getAgentSessionAttachmentClaimer()
  if (!store || !claim) {
    throw new Error('Destination attachment store unavailable.')
  }
  for (const file of files) {
    const { bytes, image } = attachmentBytes(file)
    const path = await store.storeFile(file.name, bytes)
    body.blocks.push(
      image
        ? { type: 'image-ref', path, alt: file.name }
        : { type: 'text', text: JSON.stringify(path) }
    )
  }
  await claim(sessionId, body)
}
