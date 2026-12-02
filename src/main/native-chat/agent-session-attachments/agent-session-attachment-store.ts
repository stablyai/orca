// Per-upload directories preserve original filenames without collisions; atomic commit hides partial bytes.

import { AttachmentUploaderChats } from './agent-session-attachment-uploader-chats'
import { readAttachmentTextChunk } from './agent-session-attachment-text-read'
import type { AttachmentTextRequest } from '../../../shared/attachment-text/attachment-text-source'
import { createHash, randomUUID } from 'node:crypto'
import { appendFile, rm, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import {
  sanitizeAgentSessionAttachmentName,
  type AgentSessionAttachmentUploadCommitResult
} from '../../../shared/agent-session/agent-session-attachments'
import type { RuntimeFilePreviewResult } from '../../../shared/file-content/runtime-file-read'
import { readAuthorizedDocPreviewFile } from '../../../shared/document-preview/doc-preview-file-access'
import { renameFileWithWindowsRetryAsync } from '../../../shared/file-write/windows-retry-file-operations'
import {
  createUploadFolder,
  removeOwnedUpload,
  writeContent
} from './agent-session-attachment-folder-ownership'
import { IMAGE_FILE_MIME_TYPES } from '../../../shared/file-preview/image-mime-types'
import {
  LOCAL_PREVIEWABLE_BINARY_MAX_BYTES,
  assertPreviewWithinTransportBudget,
  previewableBinaryByteLimit
} from '../../runtime/files/file-preview-budget'
import { ChunkedUploadRegistry, nextChunkedUploadLength } from './chunked-upload-registry'
import {
  AGENT_SESSION_ATTACHMENT_PART_FILE,
  parseAgentSessionAttachmentStorePath
} from './agent-session-attachment-references'

const UPLOAD_MAX_CONCURRENT = 8
const UPLOAD_IDLE_TTL_MS = 5 * 60 * 1000
const NOT_FOUND = 'Attachment upload was not found'
const NOT_AN_IMAGE = 'Not an attachment image'
const PREVIEW_TOO_LARGE = 'file_too_large'

function isTooLarge(error: unknown): boolean {
  return error instanceof Error && error.message === PREVIEW_TOO_LARGE
}

type InFlightUpload = {
  callerKey: string
  uploadDir: string
  name: string
  /** Null for an item's staged upload, which no chat holds yet. */
  sessionId: string | null
  expectedLength: number
  receivedLength: number
  /** Set once this upload created its folder or part file, so teardown undoes only those. */
  owned: boolean
  part: boolean
}

export type AgentSessionAttachmentStoreOptions = {
  hasSession: (sessionId: string) => boolean
  /** The chats whose messages claim an upload; absent where no journal holds claims. */
  claimingSessions?: (uploadId: string) => Promise<readonly string[]>
}

export class AgentSessionAttachmentStore {
  private readonly uploads = new ChunkedUploadRegistry<InFlightUpload>({
    maxConcurrent: UPLOAD_MAX_CONCURRENT,
    ttlMs: UPLOAD_IDLE_TTL_MS,
    tooManyMessage: 'Too many attachment uploads are in progress',
    notFoundMessage: NOT_FOUND,
    onExpire: (upload) => void removeOwnedUpload(upload)
  })

  // Latest content write per folder, and pending writes by file so a re-send queues nothing.
  private readonly contentWrites = new Map<string, Promise<void>>()
  private readonly pendingContent = new Set<string>()
  // The chat each upload this launch was made for: it reads its file back before any message claims it
  // (a composer chip's thumbnail), which a shared agent's guard asks the claims for.
  private readonly uploadedFor = new AttachmentUploaderChats()

  constructor(
    readonly rootDir: string,
    private readonly options: AgentSessionAttachmentStoreOptions
  ) {}

  isUploadInFlight(uploadId: string): boolean {
    return this.uploads.has(uploadId) || this.contentWrites.has(uploadId)
  }

  async startUpload(args: {
    callerKey: string
    sessionId: string
    name: string
    byteLength: number
  }): Promise<{ uploadId: string }> {
    if (!this.options.hasSession(args.sessionId)) {
      throw new Error('This chat is not on this host')
    }
    return this.stageUpload(args)
  }

  /** Only after the caller has verified the destination on this host. */
  async stageUpload(args: {
    callerKey: string
    sessionId?: string
    name: string
    byteLength: number
  }): Promise<{ uploadId: string }> {
    const name = sanitizeAgentSessionAttachmentName(args.name)
    const uploadId = this.uploads.create((id) => ({
      callerKey: args.callerKey,
      uploadDir: join(this.rootDir, id),
      name,
      sessionId: args.sessionId ?? null,
      expectedLength: args.byteLength,
      receivedLength: 0,
      owned: false,
      part: false
    }))
    const upload = this.uploads.peek(uploadId)!
    this.uploads.begin(uploadId)
    try {
      await createUploadFolder(this.rootDir, upload.uploadDir)
      upload.owned = true
      const partPath = join(upload.uploadDir, AGENT_SESSION_ATTACHMENT_PART_FILE)
      await writeFile(partPath, '', { flag: 'wx' })
      upload.part = true
    } catch (error) {
      await this.settleFailed(uploadId, upload, error)
    }
    await this.settle(uploadId, upload, 'idle')
    return { uploadId }
  }

  async appendChunk(args: {
    callerKey: string
    uploadId: string
    offset: number
    contentBase64: string
  }): Promise<{ receivedBytes: number }> {
    const upload = this.requireOwned(args.uploadId, args.callerKey)
    if (this.uploads.isWorking(args.uploadId)) {
      throw new Error('Attachment chunk is already being written')
    }
    const bytes = Buffer.from(args.contentBase64, 'base64')
    const nextLength = nextChunkedUploadLength(upload, args.offset, bytes.byteLength, {
      outOfOrder: 'Attachment chunk offset is out of order',
      exceeded: 'Attachment upload exceeded its declared size'
    })
    this.uploads.begin(args.uploadId)
    let failure: { error: unknown } | undefined
    try {
      await appendFile(join(upload.uploadDir, AGENT_SESSION_ATTACHMENT_PART_FILE), bytes)
      upload.receivedLength = nextLength
    } catch (error) {
      failure = { error }
    }
    await this.settle(args.uploadId, upload, 'idle')
    if (failure) {
      throw failure.error
    }
    return { receivedBytes: upload.receivedLength }
  }

  async commitUpload(args: {
    callerKey: string
    uploadId: string
  }): Promise<AgentSessionAttachmentUploadCommitResult> {
    const upload = this.requireOwned(args.uploadId, args.callerKey)
    if (this.uploads.isWorking(args.uploadId)) {
      throw new Error('Attachment chunk is still being written')
    }
    const finalPath = join(upload.uploadDir, upload.name)
    // Keep uploads in flight until rename so slow commits cannot race part-file sweeping.
    this.uploads.begin(args.uploadId)
    try {
      if (upload.receivedLength !== upload.expectedLength) {
        throw new Error('Attachment upload is incomplete')
      }
      // Retry transient Windows antivirus/indexer holds instead of discarding the upload.
      await renameFileWithWindowsRetryAsync(
        join(upload.uploadDir, AGENT_SESSION_ATTACHMENT_PART_FILE),
        finalPath
      )
      if (upload.sessionId !== null) {
        this.uploadedFor.remember(args.uploadId, upload.sessionId)
      }
    } catch (error) {
      await this.settleFailed(args.uploadId, upload, error)
    }
    // Aborted mid-rename: the file stays unclaimed, so the sweep's unclaimed rule removes it.
    await this.settle(args.uploadId, upload, 'done')
    return { path: finalPath, name: upload.name, byteLength: upload.receivedLength }
  }

  /** Fresh files rely on the sweep's one-hour grace rather than in-flight tracking. */
  async storeFile(name: string, bytes: Buffer): Promise<string> {
    return this.storeWith(name, (partPath) => writeFile(partPath, bytes, { flag: 'wx' }))
  }

  /** One committed upload whose hidden part file `write` fills, renamed into place; returns its
   *  path. Not in flight meanwhile: the sweep leaves a folder this new alone for an hour. */
  async storeWith(name: string, write: (partPath: string) => Promise<void>): Promise<string> {
    const upload = { uploadDir: join(this.rootDir, randomUUID()), owned: false, part: false }
    const finalPath = join(upload.uploadDir, sanitizeAgentSessionAttachmentName(name))
    try {
      await createUploadFolder(this.rootDir, upload.uploadDir)
      upload.owned = true
      upload.part = true
      const partPath = join(upload.uploadDir, AGENT_SESSION_ATTACHMENT_PART_FILE)
      await write(partPath)
      // Rename is the commit: nothing fallible may follow it.
      await renameFileWithWindowsRetryAsync(partPath, finalPath)
    } catch (error) {
      await removeOwnedUpload(upload)
      throw error
    }
    return finalPath
  }

  /** Same bytes on the same UTC day, same path, so a re-sent image keeps one file. A reused folder is
   *  at most a day old, so the sweep cannot have marked it. The write finishes in the background;
   *  reads of the path wait for it through `whenWritten`. */
  storeContent(bytes: Buffer, extension: string): string {
    const day = Math.floor(Date.now() / (24 * 60 * 60 * 1000))
    const digest = createHash('sha256').update(bytes).update(`:${day}`).digest('hex')
    const uploadId = [
      digest.slice(0, 8),
      digest.slice(8, 12),
      digest.slice(12, 16),
      digest.slice(16, 20),
      digest.slice(20, 32)
    ].join('-')
    const uploadDir = join(this.rootDir, uploadId)
    const path = join(uploadDir, `image${extension}`)
    if (this.pendingContent.has(path)) {
      return path
    }
    // One write per folder at a time: concurrent ones would share its part file.
    const written = (this.contentWrites.get(uploadId) ?? Promise.resolve())
      .then(() => writeContent(uploadDir, path, bytes))
      // Once more, in case a sweep removed a crash-left part folder mid-write.
      .catch(() => writeContent(uploadDir, path, bytes))
      .catch(() => {})
    this.contentWrites.set(uploadId, written)
    this.pendingContent.add(path)
    void written.then(() => {
      this.pendingContent.delete(path)
      if (this.contentWrites.get(uploadId) === written) {
        this.contentWrites.delete(uploadId)
      }
    })
    return path
  }

  /** Settles once a pending `storeContent` write of this store path has finished or failed. */
  async whenWritten(filePath: string): Promise<void> {
    const uploadId = parseAgentSessionAttachmentStorePath(this.rootDir, filePath)?.uploadId
    await (uploadId ? this.contentWrites.get(uploadId) : undefined)
  }

  async abortUpload(args: { callerKey: string; uploadId: string }): Promise<{ aborted: true }> {
    const upload = this.uploads.peek(args.uploadId)
    if (upload) {
      if (upload.callerKey !== args.callerKey) {
        throw new Error(NOT_FOUND)
      }
      // Mid-I/O, the undo waits for that I/O to settle; the upload keeps its slot until then.
      if (this.uploads.retire(args.uploadId)) {
        await removeOwnedUpload(upload)
      }
    }
    return { aborted: true }
  }

  /** Refuse out-of-store paths and previews exceeding the remote reply budget. */
  readTextChunk(request: AttachmentTextRequest, maxContentBytes?: number) {
    return readAttachmentTextChunk(this.rootDir, request, maxContentBytes)
  }

  /** The chats whose messages claim the stored file at `filePath`, and the one it was uploaded for this
   *  launch; none for a path outside the store. */
  async claimingSessions(filePath: string): Promise<readonly string[]> {
    const stored = parseAgentSessionAttachmentStorePath(this.rootDir, filePath)
    if (!stored) {
      return []
    }
    const claimed = (await this.options.claimingSessions?.(stored.uploadId)) ?? []
    const uploader = this.uploadedFor.chatOf(stored.uploadId)
    return uploader && !claimed.includes(uploader) ? [...claimed, uploader] : claimed
  }

  async readPreview(filePath: string, maxContentBytes?: number): Promise<RuntimeFilePreviewResult> {
    if (
      !IMAGE_FILE_MIME_TYPES[extname(filePath).toLowerCase()] ||
      !parseAgentSessionAttachmentStorePath(this.rootDir, filePath)
    ) {
      throw new Error(NOT_AN_IMAGE)
    }
    await this.whenWritten(filePath)
    let read: Awaited<ReturnType<typeof readAuthorizedDocPreviewFile>>
    try {
      read = await readAuthorizedDocPreviewFile({
        boundaryPath: this.rootDir,
        entryPath: filePath,
        implicitRootPath: null,
        authorizedRootPaths: [],
        targetPath: filePath,
        maxTextBytes: 0,
        maxBinaryBytes:
          maxContentBytes === undefined
            ? LOCAL_PREVIEWABLE_BINARY_MAX_BYTES
            : previewableBinaryByteLimit(maxContentBytes)
      })
    } catch (error) {
      // Uniform failures reveal nothing about unrelated server files.
      throw new Error(isTooLarge(error) ? PREVIEW_TOO_LARGE : NOT_AN_IMAGE)
    }
    if (!read.isBinary || !read.mimeType?.startsWith('image/')) {
      throw new Error(NOT_AN_IMAGE)
    }
    return assertPreviewWithinTransportBudget(
      { content: read.content, isBinary: true, isImage: true, mimeType: read.mimeType },
      maxContentBytes
    )
  }

  clearInFlightForTests(): void {
    this.uploads.clear()
  }

  /** Ends `uploadId`'s I/O; one aborted meanwhile is undone now and reported gone. */
  private async settle(
    uploadId: string,
    upload: InFlightUpload,
    next: 'idle' | 'done'
  ): Promise<void> {
    if (this.uploads.settle(uploadId, next)) {
      await removeOwnedUpload(upload)
      throw new Error(NOT_FOUND)
    }
  }

  /** Ends `uploadId` after failed I/O; one aborted meanwhile reports gone, as a success would. */
  private async settleFailed(
    uploadId: string,
    upload: InFlightUpload,
    error: unknown
  ): Promise<never> {
    const aborted = this.uploads.settle(uploadId, 'done')
    await removeOwnedUpload(upload)
    throw aborted ? new Error(NOT_FOUND) : error
  }

  private requireOwned(uploadId: string, callerKey: string): InFlightUpload {
    const upload = this.uploads.require(uploadId)
    // Do not reveal another caller's upload existence.
    if (upload.callerKey !== callerKey) {
      throw new Error(NOT_FOUND)
    }
    return upload
  }
}

export async function removeQuietly(path: string): Promise<void> {
  // Retry cleanup failures at the next sweep.
  await rm(path, { recursive: true, force: true }).catch(() => {})
}
