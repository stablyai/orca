import { encodeBase64Bytes } from '@/lib/base64-bytes'
import {
  isBrowserAttachmentFileToken,
  isBrowserDirectoryFile,
  readBrowserAttachmentFile,
  readBrowserFolder,
  type BrowserFolder
} from '@/lib/files/drop/browser-attachment-files'
import { describeRemoteImportBudgetExcess } from '../../../../../shared/file-import/remote-import-limits'
import { FILE_BYTES_WRITE_CHUNK_BYTES } from '../../../../../shared/file-write/file-bytes-write'
import type {
  RuntimeUploadFileStreamRequest,
  StageRuntimeUploadResult,
  StagedRuntimeUploadEntry,
  StagedRuntimeUploadSource
} from '../../../../../shared/file-import/runtime-upload-staging-contract'
import { callEnvironmentEnvelope } from '../../runtime/client/web-runtime-calls'

const UPLOAD_CHUNK_TIMEOUT_MS = 30_000

function fileIdentity(file: File) {
  // Browsers expose no inode or device; zero disables those identity checks.
  return { byteLength: file.size, inode: 0, deviceId: 0, modifiedAtMs: file.lastModified }
}

function stageBrowserFolder(
  sourcePath: string,
  folder: BrowserFolder,
  totalBytesBefore: number
): { source: StagedRuntimeUploadSource; byteLength: number } {
  if (folder.error !== undefined) {
    return { source: { sourcePath, status: 'failed', reason: folder.error }, byteLength: 0 }
  }
  const entries: StagedRuntimeUploadEntry[] = [{ relativePath: '', kind: 'directory' }]
  let byteLength = 0
  for (const entry of folder.entries) {
    if (entry.kind === 'directory') {
      entries.push(entry)
      continue
    }
    byteLength += entry.file.size
    const overBudget = describeRemoteImportBudgetExcess(
      `${folder.name}/${entry.relativePath}`,
      entry.file.size,
      totalBytesBefore + byteLength
    )
    if (overBudget) {
      return { source: { sourcePath, status: 'failed', reason: overBudget }, byteLength: 0 }
    }
    entries.push({ relativePath: entry.relativePath, kind: 'file', ...fileIdentity(entry.file) })
  }
  return {
    source: { sourcePath, status: 'staged', name: folder.name, kind: 'directory', entries },
    byteLength
  }
}

/** Browser drops carry held tokens instead of paths: a File stages as one file, a walked folder as a tree. */
export function stageBrowserFilesForRuntimeUpload(args: {
  sourcePaths: string[]
}): Promise<StageRuntimeUploadResult> {
  let totalBytes = 0
  return Promise.resolve({
    sources: args.sourcePaths.map((sourcePath): StagedRuntimeUploadSource => {
      if (!isBrowserAttachmentFileToken(sourcePath)) {
        return { sourcePath, status: 'skipped', reason: 'unsupported' }
      }
      const folder = readBrowserFolder(sourcePath)
      if (folder) {
        const staged = stageBrowserFolder(sourcePath, folder, totalBytes)
        totalBytes += staged.byteLength
        return staged.source
      }
      const file = readBrowserAttachmentFile(sourcePath)
      if (!file) {
        return { sourcePath, status: 'skipped', reason: 'missing' }
      }
      // A folder dropped where folders are not walked arrives as an empty File, and a backslash would become a path separator on the host.
      if (isBrowserDirectoryFile(file) || file.name.includes('\\')) {
        return { sourcePath, status: 'skipped', reason: 'unsupported' }
      }
      const overBudget = describeRemoteImportBudgetExcess(
        file.name,
        file.size,
        totalBytes + file.size
      )
      if (overBudget) {
        return { sourcePath, status: 'failed', reason: overBudget }
      }
      totalBytes += file.size
      return {
        sourcePath,
        status: 'staged',
        name: file.name,
        kind: 'file',
        entries: [{ relativePath: '', kind: 'file', ...fileIdentity(file) }]
      }
    })
  })
}

function heldUploadFile(request: RuntimeUploadFileStreamRequest): File | null {
  if (!request.entryRelativePath) {
    return readBrowserAttachmentFile(request.sourceRootPath)
  }
  return readBrowserFolder(request.sourceRootPath)?.files.get(request.entryRelativePath) ?? null
}

/** Streams a held browser File to the host's temp path one slice at a time, like main does for disk files. */
export async function uploadBrowserFileToRuntime(
  request: RuntimeUploadFileStreamRequest
): Promise<{ byteLength: number }> {
  const file = heldUploadFile(request)
  if (!file) {
    throw new Error('The dropped file is no longer available; drop it again')
  }
  if (
    file.size !== request.expected.byteLength ||
    file.lastModified !== request.expected.modifiedAtMs
  ) {
    throw new Error(`File changed since it was staged: '${file.name}'`)
  }
  let offset = 0
  do {
    const bytes = new Uint8Array(
      await file.slice(offset, offset + FILE_BYTES_WRITE_CHUNK_BYTES).arrayBuffer()
    )
    if (bytes.byteLength === 0 && offset < file.size) {
      throw new Error(`File truncated during upload: '${file.name}'`)
    }
    await sendChunk(request, encodeBase64Bytes(bytes), offset > 0)
    offset += bytes.byteLength
  } while (offset < file.size)
  return { byteLength: offset }
}

async function sendChunk(
  request: RuntimeUploadFileStreamRequest,
  contentBase64: string,
  append: boolean
): Promise<void> {
  const response = await callEnvironmentEnvelope(
    request.environmentId,
    'files.writeBase64Chunk',
    {
      worktree: request.worktree,
      relativePath: request.relativePath,
      contentBase64,
      append,
      expectedSshTargetId: request.expectedSshTargetId,
      expectedSshConnectionGeneration: request.expectedSshConnectionGeneration,
      expectedExecutionHostId: request.expectedExecutionHostId
    },
    UPLOAD_CHUNK_TIMEOUT_MS,
    request.expectedEnvironmentPairingRevision,
    request.expectedEnvironmentRuntimeId
  )
  if (!response.ok) {
    throw new Error(response.error.message || response.error.code)
  }
}
