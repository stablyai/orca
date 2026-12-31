import { extname } from 'node:path'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { RuntimeFileCommandHost } from './file-command-host'
import type {
  RuntimeFileReadResult,
  RuntimeFilePreviewResult,
  RuntimeFileReadChunkResult
} from '../../../shared/file-content/runtime-file-read'
import { isMobileBinaryPath, isSafeMobileRelativePath } from './mobile-file-kind'
import { joinWorktreeRelativePath } from '../../filesystem/runtime-relative-paths'
import { truncateMobileFilePreview } from '../terminal/artifacts/artifact-integrity'
import {
  guardRuntimeLinkedRead,
  guardRuntimeRead,
  guardRuntimeSaveRead,
  requireLocalRuntimeFileRoute,
  requireRuntimeFileProvider,
  resolveFileExplorerPath,
  resolveFileExplorerPaths
} from './file-target'
import {
  LOCAL_PREVIEWABLE_BINARY_MAX_BYTES,
  MOBILE_FILE_READ_MAX_BYTES,
  RUNTIME_PREVIEWABLE_BINARY_MIME_TYPES,
  assertPreviewWithinTransportBudget,
  previewableBinaryByteLimit
} from './file-preview-budget'
import type {
  AttachmentTextChunk,
  AttachmentTextRequest
} from '#shared/attachment-text/attachment-text-source'
import { remoteRpcResultExceedsContentBudget } from '#shared/remote-runtime/rpc/remote-rpc-content-budget'
import {
  readSnapshotFileRange,
  readLocalFileRange
} from '../../filesystem/local-file-io/local-file-range-read'
import {
  openLocalRegularFile,
  readImageFileSignature,
  readLocalFilePrefix
} from '../../filesystem/local-file-io/local-regular-file-read'
import { windowsFsPath } from '../../wsl/filesystem/wsl-unc-drive-fs-path'
import { resolveLocalFileRequestPath } from '../../filesystem/access/local-file-access-resolution'
import type { LocalFileAccess } from '../../../shared/file-access/local-file-access'
import {
  filePreviewExtension,
  filePreviewForPath
} from '../../../shared/file-preview/file-preview-kind'
import { detectImageFileSignature } from '../../../shared/file-content/image-file-signature'
import { resolveRuntimeAuthorizedPath } from './chat-scratch-file-root'
import { isTaskFolderLinkedDocument } from './task-folder-linked-document'
import { resolveRuntimeReadAuthorizedPath } from './runtime-read-authorized-path'
import {
  NodeFileReadTooLargeError,
  readNodeFileWithinLimit
} from '../../../shared/file-content/node-bounded-file-reader'
import { isBinaryBuffer } from '../../../shared/file-preview/binary-buffer'
import type {
  DocPreviewFileAccessResult,
  DocPreviewFileChunk,
  DocPreviewFileChunkRequest,
  DocPreviewFileTarget
} from '../../../shared/document-preview/doc-preview-file-access'
import type { LocalFilesystemProvider } from '../../providers/filesystem/local-provider'

const CHAT_IMAGE_ACCESS: LocalFileAccess = { kind: 'chat-image' }

type RuntimeFileReadHost = Pick<RuntimeFileCommandHost, 'requireStore' | 'resolveRuntimeFileTarget'>

export class RuntimeFileReads {
  constructor(private readonly host: RuntimeFileReadHost) {}

  async readMobileFile(
    worktreeSelector: string,
    relativePath: string,
    options: RuntimeReadOptions = {}
  ): Promise<RuntimeFileReadResult> {
    const store = this.host.requireStore()
    const target = await this.host.resolveRuntimeFileTarget(worktreeSelector)
    const { worktree } = target
    requireLocalRuntimeFileRoute(target)
    if (!isSafeMobileRelativePath(relativePath)) {
      throw new Error('invalid_relative_path')
    }
    if (isMobileBinaryPath(relativePath)) {
      throw new Error('binary_file')
    }

    const filePath = joinWorktreeRelativePath(worktree.path, relativePath)
    const { content, size } = await readLocalMobileFile(filePath, store, options)
    const truncated = truncateMobileFilePreview(content)

    return {
      worktree: worktree.id,
      relativePath,
      content: truncated.content,
      truncated: truncated.truncated,
      // Why: a truncated read only holds the first 512 KB; the note shows the file's real size.
      byteLength: truncated.truncated ? size : truncated.byteLength
    }
  }

  async readFileExplorerPreview(
    worktreeSelector: string,
    relativePath: string,
    maxContentBytes?: number,
    options: { allowProjectFolderLinks?: boolean } = {}
  ): Promise<RuntimeFilePreviewResult> {
    const target = await resolveFileExplorerPath(this.host, worktreeSelector, relativePath)
    requireLocalRuntimeFileRoute(target)
    const filePath = await authorizeRuntimeReadPath(target.path, this.host.requireStore(), options)
    const mimeType = RUNTIME_PREVIEWABLE_BINARY_MIME_TYPES[extname(filePath).toLowerCase()]
    const buffer = await readPreviewBytes(
      filePath,
      mimeType ? binaryPreviewMaxBytes(maxContentBytes) : MOBILE_FILE_READ_MAX_BYTES
    )
    if (mimeType) {
      return assertPreviewWithinTransportBudget(
        { content: buffer.toString('base64'), isBinary: true, isImage: true, mimeType },
        maxContentBytes
      )
    }

    if (isBinaryBuffer(buffer)) {
      return assertPreviewWithinTransportBudget({ content: '', isBinary: true }, maxContentBytes)
    }
    return assertPreviewWithinTransportBudget(
      { content: buffer.toString('utf-8'), isBinary: false },
      maxContentBytes
    )
  }

  async readDocPreviewFile(
    worktreeSelector: string,
    relativePath: string,
    entryRelativePath: string,
    implicitRootRelativePath: string | null,
    authorizedRootRelativePaths: string[],
    maxContentBytes?: number
  ): Promise<DocPreviewFileAccessResult> {
    const { target, provider } = await this.resolveDocPreviewTarget(
      worktreeSelector,
      relativePath,
      entryRelativePath,
      implicitRootRelativePath,
      authorizedRootRelativePaths
    )
    if (!provider.readDocPreviewFile) {
      throw new Error('Secure document previews require a newer SSH relay')
    }
    const { readDocPreviewFile } = provider
    const file = await guardDocPreviewRead(target, () =>
      readDocPreviewFile({
        ...target,
        maxTextBytes: MOBILE_FILE_READ_MAX_BYTES,
        maxBinaryBytes: binaryPreviewMaxBytes(maxContentBytes)
      })
    )
    return assertPreviewWithinTransportBudget(file, maxContentBytes)
  }

  async readDocPreviewChunk(
    worktreeSelector: string,
    relativePath: string,
    entryRelativePath: string,
    implicitRootRelativePath: string | null,
    authorizedRootRelativePaths: string[],
    offset: number,
    length: number,
    options: Pick<DocPreviewFileChunkRequest, 'media' | 'streamHtml'> = {}
  ): Promise<DocPreviewFileChunk> {
    const { target, provider } = await this.resolveDocPreviewTarget(
      worktreeSelector,
      relativePath,
      entryRelativePath,
      implicitRootRelativePath,
      authorizedRootRelativePaths
    )
    return guardDocPreviewRead(target, () =>
      provider.readDocPreviewFileChunk({ ...target, ...options }, offset, length)
    )
  }

  private async resolveDocPreviewTarget(
    worktreeSelector: string,
    relativePath: string,
    entryRelativePath: string,
    implicitRootRelativePath: string | null,
    authorizedRootRelativePaths: string[]
  ): Promise<{ target: DocPreviewFileTarget; provider: LocalFilesystemProvider }> {
    const relativePaths = [
      '',
      entryRelativePath,
      relativePath,
      ...(implicitRootRelativePath === null ? [] : [implicitRootRelativePath]),
      ...authorizedRootRelativePaths
    ]
    const [boundary, entry, target, ...authorityRoots] = await resolveFileExplorerPaths(
      this.host,
      worktreeSelector,
      relativePaths
    )
    const implicitRoot = implicitRootRelativePath === null ? null : authorityRoots[0]
    const authorizedRoots = authorityRoots.slice(implicitRoot === null ? 0 : 1)
    const request: DocPreviewFileTarget = {
      boundaryPath: boundary.path,
      entryPath: entry.path,
      implicitRootPath: implicitRoot?.path ?? null,
      authorizedRootPaths: authorizedRoots.map((root) => root.path),
      targetPath: target.path
    }
    if (boundary.worktree.taskFolderRoot) {
      request.allowLinkedDocument = (entry, asset) =>
        isTaskFolderLinkedDocument(boundary, this.host.requireStore(), request, entry, asset)
    }
    return { target: request, provider: requireRuntimeFileProvider(target, this.host) }
  }

  async readFileExplorerChunk(
    worktreeSelector: string,
    relativePath: string,
    offset: number,
    length: number,
    options: { allowProjectFolderLinks?: boolean } = {}
  ): Promise<RuntimeFileReadChunkResult> {
    const target = await resolveFileExplorerPath(this.host, worktreeSelector, relativePath)
    requireLocalRuntimeFileRoute(target)
    const filePath = await authorizeRuntimeReadPath(target.path, this.host.requireStore(), options)
    return readLocalFileRange(filePath, offset, length)
  }

  /** A file an agent on this host named by absolute path, read where that agent runs. */
  async readHostFileChunk(
    worktreeSelector: string,
    filePath: string,
    offset: number,
    length: number
  ): Promise<RuntimeFileReadChunkResult> {
    requireLocalRuntimeFileRoute(await this.host.resolveRuntimeFileTarget(worktreeSelector))
    return guardRuntimeLinkedRead(filePath, () => readLocalFileRange(filePath, offset, length))
  }

  /** A host image a chat names, under desktop's chat-image rule; the path must be on this machine. */
  async readChatImagePreview(
    worktreeSelector: string,
    filePath: string,
    maxContentBytes?: number,
    range?: Omit<AttachmentTextRequest, 'path'>
  ): Promise<RuntimeFilePreviewResult | (AttachmentTextChunk & { mimeType?: string })> {
    requireLocalRuntimeFileRoute(await this.host.resolveRuntimeFileTarget(worktreeSelector))
    const store = this.host.requireStore()
    // Automatic loads never wake a stopped WSL distro.
    return guardRuntimeRead(filePath, async () => {
      const imagePath = await resolveLocalFileRequestPath(filePath, CHAT_IMAGE_ACCESS, store)
      // Paths inside project roots skip the rule's type check.
      const preview = filePreviewForPath(imagePath)
      const extensionless = filePreviewExtension(imagePath) === ''
      if (preview?.kind !== 'image' && !extensionless) {
        throw new Error('not_an_image')
      }
      if (range) {
        const target = windowsFsPath(imagePath)
        const { handle, stats } = await openLocalRegularFile(target)
        try {
          // Only the probe reports a permanent limit. Growth during paging invalidates the snapshot.
          if (!range.expectedSnapshot && stats.size > LOCAL_PREVIEWABLE_BINARY_MAX_BYTES) {
            throw new Error('chat_image_too_large')
          }
          const reply = await readSnapshotFileRange(
            handle,
            target,
            { ...range, path: windowsFsPath(filePath) },
            LOCAL_PREVIEWABLE_BINARY_MAX_BYTES,
            async () => {
              const mimeType = preview?.mimeType ?? (await readImageFileSignature(handle))?.mimeType
              if (!mimeType) {
                throw new Error('not_an_image')
              }
              return mimeType
            }
          )
          if (
            maxContentBytes !== undefined &&
            remoteRpcResultExceedsContentBudget(reply, maxContentBytes, ['contentBase64'])
          ) {
            throw new Error('file_too_large')
          }
          return reply
        } finally {
          await handle.close()
        }
      }
      const buffer = await readPreviewBytes(
        windowsFsPath(imagePath),
        binaryPreviewMaxBytes(maxContentBytes)
      )
      const mimeType =
        preview?.kind === 'image' ? preview.mimeType : detectImageFileSignature(buffer)?.mimeType
      if (!mimeType) {
        throw new Error('not_an_image')
      }
      return assertPreviewWithinTransportBudget(
        { content: buffer.toString('base64'), isBinary: true, isImage: true, mimeType },
        maxContentBytes
      )
    })
  }
}

/** A preview resolves its page and roots too, not just the file it asks for. */
function guardDocPreviewRead<T>(target: DocPreviewFileTarget, read: () => Promise<T>): Promise<T> {
  const { targetPath, boundaryPath, entryPath, implicitRootPath, authorizedRootPaths } = target
  const roots =
    implicitRootPath === null ? authorizedRootPaths : [implicitRootPath, ...authorizedRootPaths]
  return guardRuntimeLinkedRead(targetPath, read, [boundaryPath, entryPath, ...roots])
}

function binaryPreviewMaxBytes(maxContentBytes: number | undefined): number {
  return maxContentBytes === undefined
    ? LOCAL_PREVIEWABLE_BINARY_MAX_BYTES
    : previewableBinaryByteLimit(maxContentBytes)
}

async function readPreviewBytes(filePath: string, maxBytes: number): Promise<Buffer> {
  try {
    return (await readNodeFileWithinLimit(filePath, maxBytes, { regularFileOnly: true })).buffer
  } catch (error) {
    if (error instanceof NodeFileReadTooLargeError) {
      throw new Error('file_too_large')
    }
    throw error
  }
}

type RuntimeReadOptions = { allowProjectFolderLinks?: boolean; forSave?: boolean }

function authorizeRuntimeReadPath(
  filePath: string,
  store: RuntimeStore,
  options: RuntimeReadOptions
): Promise<string> {
  const guard = options.forSave ? guardRuntimeSaveRead : guardRuntimeRead
  return guard(filePath, () =>
    options.allowProjectFolderLinks === true
      ? resolveRuntimeReadAuthorizedPath(filePath, store)
      : resolveRuntimeAuthorizedPath(filePath, store)
  )
}

async function readLocalMobileFile(
  filePath: string,
  store: RuntimeStore,
  options: RuntimeReadOptions
): Promise<{ content: string; size: number }> {
  // Bound preview reads so large files cannot block the WebSocket.
  const { bytes, size } = await readLocalRuntimeFilePrefix(
    filePath,
    store,
    MOBILE_FILE_READ_MAX_BYTES + 1,
    options
  )
  // An extension the list does not know can still be binary; as text, a save would corrupt it.
  if (isBinaryBuffer(bytes)) {
    throw new Error('binary_file')
  }
  return { content: bytes.toString('utf8'), size }
}

export async function readLocalRuntimeFilePrefix(
  filePath: string,
  store: RuntimeStore,
  maxBytes: number,
  options: RuntimeReadOptions = {}
): Promise<{ bytes: Buffer; size: number }> {
  const { handle, stats } = await openLocalRegularFile(
    await authorizeRuntimeReadPath(filePath, store, options)
  )
  try {
    const bytes = await readLocalFilePrefix(handle, Math.min(stats.size, maxBytes))
    return { bytes, size: stats.size }
  } finally {
    await handle.close()
  }
}
