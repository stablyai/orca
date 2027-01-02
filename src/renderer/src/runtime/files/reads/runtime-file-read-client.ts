import type {
  RuntimeFileDownloadResult,
  RuntimeFileOperationArgs,
  RuntimeFileReadArgs,
  RuntimeReadableFileContent
} from '../runtime-file-client-types'
import {
  assertExternalSshReadOwnership,
  getRelativePathInsideWorktree,
  getRemoteFileArgs,
  hasRemoteRuntimeOwner,
  localAccess,
  workspaceOrScratchFileAddress
} from '../runtime-file-routing'
import { readRemoteFileContent } from './runtime-remote-file-content'
import { isAgentSessionAttachmentStorePath } from '#shared/agent-session/agent-session-attachments'
import { decodeSvgBase64, isSvgFilePath } from '#shared/file-preview/svg-document'
import type { LocalFileAccess } from '#shared/file-access/local-file-access'
import { withUncHostConfirmation } from '@/lib/files/access/unc-host-confirmation'
import {
  isHostFileOutsideWorkspaces,
  readHostFilePreview,
  readHostFileOutsideWorkspaces
} from '../grants/runtime-terminal-artifact-read'
import {
  readRemoteFilePreview,
  type RendererRuntimeFilePreviewResult
} from './runtime-paged-file-read'
import { readRuntimeAttachmentPreview } from './runtime-attachment-preview-read'
import { readRemoteChatImage, type ChatImageRead } from './runtime-chat-image-pieces'
import { downloadRemoteRuntimeFile } from './runtime-remote-file-download'

/** SVG opens as editable markup; hosts send it as image bytes, or as a URL if a viewer asks. */
export async function readRuntimeFileContent(
  args: RuntimeFileReadArgs
): Promise<RuntimeReadableFileContent> {
  if (!isSvgFilePath(args.filePath)) {
    return readRuntimeFileContentAsStored(args)
  }
  const result = await readRuntimeFileContentAsStored({ ...args, pageOversizedBinary: false })
  // Why: a new, empty SVG comes back as zero image bytes, which is still editable (empty) markup.
  const isEmptySvg =
    result.isImage === true && result.mimeType === 'image/svg+xml' && !result.mediaUrl
  const markup =
    result.isBinary && (result.content || isEmptySvg) ? decodeSvgBase64(result.content) : null
  if (markup === null) {
    return result
  }
  return {
    content: markup,
    isBinary: false,
    ...(result.fileIdentity ? { fileIdentity: result.fileIdentity } : {})
  }
}

/** Text-editor reads decode BOM-marked UTF-16 text; every other reader keeps the stored bytes, so
 *  it can never write a UTF-16 file back as UTF-8. Remote reads stay binary for now. */
export function readEditorRuntimeFileContent(
  args: RuntimeFileReadArgs
): Promise<RuntimeReadableFileContent> {
  return readRuntimeFileContent({ ...args, decodeUtf16Bom: true })
}

/** Reads a file of the worktree behind a file-operation context. */
export function readWorktreeFileContent(
  context: RuntimeFileOperationArgs,
  filePath: string
): Promise<RuntimeReadableFileContent> {
  return readRuntimeFileContent({
    target: context.target,
    filePath,
    relativePath: getRelativePathInsideWorktree(context.worktreePath, filePath) ?? undefined,
    worktreeId: context.worktreeId ?? undefined,
    connectionId: context.connectionId,
    expectedExternalSshTargetId: context.expectedExternalSshTargetId,
    expectedEnvironmentPairingRevision: context.expectedEnvironmentPairingRevision,
    expectedEnvironmentRuntimeId: context.expectedEnvironmentRuntimeId
  })
}

async function readRuntimeFileContentAsStored({
  target,
  filePath,
  relativePath,
  worktreeId,
  connectionId,
  expectedExternalSshTargetId,
  includeLocalLogMetadata,
  access,
  terminalArtifactGrantId,
  expectedEnvironmentPairingRevision,
  expectedEnvironmentRuntimeId,
  pageOversizedBinary,
  wakeWslDistro,
  decodeUtf16Bom,
  notebookLimit
}: RuntimeFileReadArgs): Promise<RuntimeReadableFileContent> {
  assertExternalSshReadOwnership(target, connectionId, expectedExternalSshTargetId)
  if (target.kind !== 'environment' || !worktreeId) {
    if (expectedEnvironmentRuntimeId !== undefined) {
      throw new Error('Pinned runtime read requires a remote worktree')
    }
    const readLocal = () =>
      window.api.fs.readFile({
        filePath,
        connectionId,
        includeLocalLogMetadata,
        notebookLimit,
        ...localAccess(connectionId, access),
        ...(wakeWslDistro && !connectionId ? { wakeWslDistro } : {}),
        ...(decodeUtf16Bom ? { decodeUtf16Bom: true } : {}),
        // A viewer reads images and PDFs by URL; baseline checks keep base64.
        ...(pageOversizedBinary && !connectionId ? { rangePreview: true } : {})
      })
    return !connectionId && access?.kind === 'user-file'
      ? withUncHostConfirmation(readLocal, { stickyCancel: true })
      : readLocal()
  }
  // Why: decided synchronously so ordinary reads pin their pairing without an extra await.
  if (isHostFileOutsideWorkspaces({ filePath, relativePath, grantId: terminalArtifactGrantId })) {
    if (expectedEnvironmentRuntimeId !== undefined) {
      throw new Error('Pinned runtime read is not supported for files outside workspaces')
    }
    return readHostFileOutsideWorkspaces({
      target,
      worktreeId,
      filePath,
      relativePath,
      grantId: terminalArtifactGrantId,
      expectedEnvironmentPairingRevision,
      pageOversizedBinary: pageOversizedBinary === true
    })
  }
  const address = workspaceOrScratchFileAddress(worktreeId, relativePath, filePath)
  if (!address) {
    throw new Error('Remote file is outside the owning runtime worktree')
  }

  const { worktreeSelector: worktree, relativePath: rel } = address
  return readRemoteFileContent(
    { target, worktree, relativePath: rel, expectedEnvironmentPairingRevision },
    { pageOversizedBinary: pageOversizedBinary === true, expectedEnvironmentRuntimeId }
  )
}

export async function readRuntimeFilePreview(
  context: RuntimeFileOperationArgs,
  filePath: string,
  access?: LocalFileAccess,
  options?: { preferBinaryBytes?: boolean } & ChatImageRead
): Promise<RendererRuntimeFilePreviewResult> {
  assertExternalSshReadOwnership(
    context.target,
    context.connectionId,
    context.expectedExternalSshTargetId
  )
  const remoteArgs = getRemoteFileArgs(context, filePath)
  const { target: runtimeTarget, worktreeId } = context
  const chatImage = access?.kind === 'chat-image' ? { isWanted: options?.isWanted } : undefined
  // Paired-server chat attachments live outside worktrees; the owning server reads them.
  if (
    !remoteArgs &&
    runtimeTarget.kind === 'environment' &&
    isAgentSessionAttachmentStorePath(filePath)
  ) {
    return readRuntimeAttachmentPreview(
      runtimeTarget,
      filePath,
      context.expectedEnvironmentPairingRevision,
      chatImage
    )
  }
  if (!remoteArgs) {
    if (chatImage && runtimeTarget.kind === 'environment' && worktreeId) {
      return readHostFilePreview(
        {
          target: runtimeTarget,
          worktreeId,
          absolutePath: filePath,
          expectedEnvironmentPairingRevision: context.expectedEnvironmentPairingRevision
        },
        chatImage
      )
    }
    if (hasRemoteRuntimeOwner(context)) {
      throw new Error('Remote file is outside the owning runtime worktree')
    }
    return window.api.fs.readFile({
      filePath,
      connectionId: context.connectionId,
      ...localAccess(context.connectionId, access)
    })
  }
  const address = {
    target: remoteArgs.target,
    worktree: remoteArgs.worktreeSelector,
    relativePath: remoteArgs.relativePath,
    expectedEnvironmentPairingRevision: context.expectedEnvironmentPairingRevision
  }
  if (chatImage) {
    return readRemoteChatImage(address, chatImage)
  }
  const { preferBinaryBytes } = options ?? {}
  return readRemoteFilePreview(address, { pageOversized: true, preferBinaryBytes })
}

export async function downloadRuntimeFile(
  context: RuntimeFileOperationArgs,
  filePath: string,
  suggestedName: string
): Promise<RuntimeFileDownloadResult> {
  assertExternalSshReadOwnership(
    context.target,
    context.connectionId,
    context.expectedExternalSshTargetId
  )
  const remoteArgs = getRemoteFileArgs(context, filePath)
  if (!remoteArgs) {
    if (hasRemoteRuntimeOwner(context)) {
      throw new Error('Remote file is outside the owning runtime worktree')
    }
    if (context.connectionId) {
      return window.api.fs.downloadFile({ filePath, connectionId: context.connectionId })
    }
    const result = await readRuntimeFilePreview(context, filePath)
    return window.api.fs.saveDownloadedFile({
      suggestedName,
      content: result.content,
      encoding: result.isBinary ? 'base64' : 'utf8'
    })
  }

  return downloadRemoteRuntimeFile(remoteArgs, suggestedName)
}
