// Per-upload directories preserve original filenames without collisions; atomic commit hides partial bytes.

import { AttachmentUploaderChats } from './agent-session-attachment-uploader-chats'
import {
  createInFlightUpload,
  type InFlightUpload,
  type UploadRequest
} from './agent-session-attachment-in-flight-upload'
import { readAttachmentPreview } from './agent-session-attachment-preview-read'
import { readAttachmentTextChunk } from './agent-session-attachment-text-read'
import { attachmentContentUploadId } from './agent-session-attachment-content-id'
import type { AttachmentTextRequest } from '../../../shared/attachment-text/attachment-text-source'
import { appendFile, rm, statfs, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  AGENT_SESSION_ATTACHMENT_MAX_BYTES,
  sanitizeAgentSessionAttachmentName,
  type AgentSessionAttachmentUploadCommitResult,
  type AgentSessionAttachmentUploadStartResult
} from '../../../shared/agent-session/agent-session-attachments'
import type { RuntimeFilePreviewResult } from '../../../shared/file-content/runtime-file-read'
import { renameFileWithWindowsRetryAsync } from '../../../shared/file-write/windows-retry-file-operations'
import {
  createUploadFolder,
  writeNewAttachment,
  removeOwnedUpload,
  writeContent
} from './agent-session-attachment-folder-ownership'
import { ChunkedUploadRegistry, nextChunkedUploadLength } from './chunked-upload-registry'
import {
  AGENT_SESSION_ATTACHMENT_PART_FILE,
  isAgentSessionAttachmentUploadId,
  parseAgentSessionAttachmentStorePath
} from './agent-session-attachment-references'

const UPLOAD_MAX_CONCURRENT = 8
const MAX_QUEUED_APPEND_CHUNKS = 8
const UPLOAD_IDLE_TTL_MS = 5 * 60 * 1000
const NOT_FOUND = 'Attachment upload was not found'
type OwnedUpload = { callerKey: string; uploadId: string }

export type AgentSessionAttachmentStoreOptions = {
  hasSession: (sessionId: string) => boolean
  /** The chats whose messages claim an upload; absent where no journal holds claims. */
  claimingSessions?: (uploadId: string) => Promise<readonly string[]>
  /** The uploads a chat's messages claim; absent where no journal holds claims. */
  claimedUploads?: (sessionId: string) => Promise<readonly string[]>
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
  private contentWritesFailing = false
  // The chat each upload this launch was made for: it reads its file back before any message claims it
  // (a composer chip's thumbnail), which a shared agent's guard asks the claims for.
  private readonly uploadedFor = new AttachmentUploaderChats(UPLOAD_IDLE_TTL_MS)

  constructor(
    readonly rootDir: string,
    private readonly options: AgentSessionAttachmentStoreOptions
  ) {}

  isUploadInFlight(uploadId: string): boolean {
    return this.uploads.has(uploadId) || this.contentWrites.has(uploadId)
  }

  async startUpload(
    args: UploadRequest & { sessionId: string }
  ): Promise<AgentSessionAttachmentUploadStartResult> {
    if (!this.options.hasSession(args.sessionId)) {
      throw new Error('This chat is not on this host')
    }
    if (args.pasteId) {
      // The prior commit may still be renaming its file when the phone reconnects.
      const releasing = this.uploads.retireMatching(
        (u) =>
          u.pasteId === args.pasteId &&
          u.callerKey === args.callerKey &&
          u.sessionId === args.sessionId
      )
      if (releasing) {
        await releasing
        if (!this.options.hasSession(args.sessionId)) {
          throw new Error('This chat is not on this host')
        }
      }
    }
    const prior = args.pasteId ? this.uploadedFor.replay(args) : undefined
    return prior ?? this.stageUpload(args)
  }

  /** Only after the caller has verified the destination on this host. */
  async stageUpload(args: UploadRequest): Promise<{ uploadId: string }> {
    const name = sanitizeAgentSessionAttachmentName(args.name)
    const { uploadId, upload } = this.uploads.createWorking((id) =>
      createInFlightUpload({ ...args, name, uploadDir: join(this.rootDir, id) })
    )
    try {
      await createUploadFolder(this.rootDir, upload.uploadDir)
      upload.owned = true
      // Snapshot pending bytes before statfs. Concurrent starts already own a slot,
      // so they cannot each spend the same free space. Preserve one legacy upload of headroom.
      const pending = this.uploads.outstandingBytes((u) => u.expectedLength - u.receivedLength)
      if (pending > AGENT_SESSION_ATTACHMENT_MAX_BYTES) {
        const space = await statfs(upload.uploadDir, { bigint: true }).catch(() => null)
        if (
          space &&
          space.blocks > 0n &&
          BigInt(pending + AGENT_SESSION_ATTACHMENT_MAX_BYTES) > space.bavail * space.bsize
        ) {
          throw new Error('Not enough free disk space on the attachment host')
        }
      }
      const partPath = join(upload.uploadDir, AGENT_SESSION_ATTACHMENT_PART_FILE)
      await writeFile(partPath, '', { flag: 'wx' })
      upload.part = true
    } catch (error) {
      await this.settleFailed(uploadId, upload, error)
    }
    await this.settle(uploadId, upload, 'idle')
    return { uploadId }
  }

  appendChunk(args: OwnedUpload & { offset: number; contentBase64: string }) {
    return this.appendBytes(args, args.offset, args.contentBase64)
  }

  uploadStreamLength(args: OwnedUpload): number {
    const upload = this.requireOwned(args.uploadId, args.callerKey)
    if (this.uploads.isWorking(args.uploadId) || upload.receivedLength !== 0) {
      throw new Error('Attachment upload has already started')
    }
    return upload.expectedLength
  }

  async appendBytes(args: OwnedUpload, offset: number, content: Uint8Array | string) {
    const upload = this.requireOwned(args.uploadId, args.callerKey)
    if (this.uploads.isWorking(args.uploadId) && upload.queuedChunks === 0) {
      throw new Error('Attachment chunk is already being written')
    }
    if (upload.queuedChunks >= MAX_QUEUED_APPEND_CHUNKS) {
      throw new Error('Too many attachment chunks are queued')
    }
    const bytes = typeof content === 'string' ? Buffer.from(content, 'base64') : content
    const nextQueuedLength = nextChunkedUploadLength(
      { expectedLength: upload.expectedLength, receivedLength: upload.queuedLength },
      offset,
      bytes.byteLength,
      {
        outOfOrder: 'Attachment chunk offset is out of order',
        exceeded: 'Attachment upload exceeded its declared size'
      }
    )
    const first = upload.queuedChunks === 0
    if (first) {
      this.uploads.begin(args.uploadId)
    }
    upload.queuedChunks += 1
    upload.queuedLength = nextQueuedLength
    let settledBytes = 0
    let writeFailure: { error: unknown } | undefined
    const write = async (): Promise<void> => {
      if (!this.uploads.peek(args.uploadId)) {
        return
      }
      if (upload.receivedLength !== offset) {
        writeFailure = { error: new Error('Attachment chunk offset is out of order') }
        return
      }
      try {
        await appendFile(join(upload.uploadDir, AGENT_SESSION_ATTACHMENT_PART_FILE), bytes)
        upload.receivedLength += bytes.byteLength
        settledBytes = upload.receivedLength
      } catch (error) {
        writeFailure = { error }
      }
    }
    // Start the first chunk synchronously so mid-append aborts see active I/O immediately.
    const finalized = (first ? write() : upload.appendChain.then(write)).then(async () => {
      upload.queuedChunks -= 1
      if (upload.queuedChunks === 0) {
        upload.queuedLength = upload.receivedLength
        await this.settle(args.uploadId, upload, 'idle')
      }
    })
    upload.appendChain = finalized.catch(() => {})
    await finalized
    if (!this.uploads.peek(args.uploadId)) {
      await upload.appendChain
      throw new Error(NOT_FOUND)
    }
    if (writeFailure) {
      throw writeFailure.error
    }
    return { receivedBytes: settledBytes }
  }

  async commitUpload(args: OwnedUpload): Promise<AgentSessionAttachmentUploadCommitResult> {
    const upload = this.requireOwned(args.uploadId, args.callerKey)
    if (this.uploads.isWorking(args.uploadId)) {
      throw new Error('Attachment chunk is still being written')
    }
    const finalPath = join(upload.uploadDir, upload.name)
    const result = { path: finalPath, name: upload.name, byteLength: upload.receivedLength }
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
      this.uploadedFor.remember(args.uploadId, upload, result)
    } catch (error) {
      await this.settleFailed(args.uploadId, upload, error)
    }
    // Aborted mid-rename: the file stays unclaimed, so the sweep's unclaimed rule removes it.
    await this.settle(args.uploadId, upload, 'done')
    return result
  }

  /** Fresh files rely on the sweep's one-hour grace rather than in-flight tracking. */
  async storeFile(name: string, bytes: Buffer): Promise<string> {
    return this.storeWith(name, (partPath) => writeFile(partPath, bytes, { flag: 'wx' }))
  }

  /** One committed upload whose hidden part file `write` fills, renamed into place; returns its
   *  path. Not in flight meanwhile: the sweep leaves a folder this new alone for an hour. */
  storeWith(
    name: string,
    write: (partPath: string) => Promise<void>,
    signal?: AbortSignal
  ): Promise<string> {
    return writeNewAttachment(this.rootDir, sanitizeAgentSessionAttachmentName(name), write, signal)
  }

  /** Same bytes, same path (see `attachmentContentUploadId`), so a re-sent image keeps one file. The
   *  write finishes in the background; reads of the path wait for it through `whenWritten`. */
  storeContent(bytes: Buffer, extension: string, baseName = 'image', acrossDays = false): string {
    const uploadId = attachmentContentUploadId(bytes, acrossDays)
    const uploadDir = join(this.rootDir, uploadId)
    const path = join(uploadDir, `${baseName}${extension}`)
    if (this.pendingContent.has(path)) {
      return path
    }
    // One write per folder at a time: concurrent ones would share its part file.
    const written = (this.contentWrites.get(uploadId) ?? Promise.resolve())
      .then(() => writeContent(uploadDir, path, bytes))
      // Once more, in case a sweep removed a crash-left part folder mid-write.
      .catch(() => writeContent(uploadDir, path, bytes))
      .then(
        () => {
          this.contentWritesFailing = false
        },
        (error: unknown) => {
          if (!this.contentWritesFailing) {
            // The code only: the path can carry the name of a person's file.
            const code = error instanceof Error && 'code' in error ? error.code : 'unknown'
            console.warn('[agent-session-attachments] Failed to store a chat file:', code)
          }
          this.contentWritesFailing = true
        }
      )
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

  async abortUpload(args: OwnedUpload): Promise<{ aborted: true }> {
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

  /** The chats whose messages claim an upload. */
  async uploadClaims(uploadId: string): Promise<readonly string[]> {
    return (await this.options.claimingSessions?.(uploadId)) ?? []
  }

  /** The uploads the chat's messages claim, newest first. */
  async claimedUploads(sessionId: string): Promise<readonly string[]> {
    const uploadIds = (await this.options.claimedUploads?.(sessionId)) ?? []
    return uploadIds.filter(isAgentSessionAttachmentUploadId)
  }

  /** The chats `uploadClaims` gives, and the one the file was uploaded for this launch. */
  async claimingSessions(filePath: string): Promise<readonly string[]> {
    const stored = parseAgentSessionAttachmentStorePath(this.rootDir, filePath)
    if (!stored) {
      return []
    }
    const claimed = await this.uploadClaims(stored.uploadId)
    const uploader = this.uploadedFor.chatOf(stored.uploadId)
    return uploader && !claimed.includes(uploader) ? [...claimed, uploader] : claimed
  }

  readPreview(filePath: string, maxContentBytes?: number): Promise<RuntimeFilePreviewResult> {
    return readAttachmentPreview(
      this.rootDir,
      filePath,
      (p) => this.whenWritten(p),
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
