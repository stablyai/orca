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
import { isAgentSessionAttachmentStorePath } from '../../../../../shared/agent-session/agent-session-attachments'
import { decodeSvgBase64, isSvgFilePath } from '../../../../../shared/file-preview/svg-document'
import type { LocalFileAccess } from '../../../../../shared/file-access/local-file-access'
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
import { downloadRemoteRuntimeFile } from './runtime-remote-file-download'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import { FILE_PASSIVE_SOURCE_CAPABILITY } from '../../../../../shared/file-access/files-runtime-capabilities'

/** Preview reads check the canonical path and the opened file on the owning host. */
export async function readWorktreeScopedText(
  context: RuntimeFileOperationArgs,
  filePath: string
): Promise<RuntimeReadableFileContent | null> {
  const { target, worktreePath, worktreeId, connectionId } = context
  assertExternalSshReadOwnership(target, connectionId, context.expectedExternalSshTargetId)
  const relativePath = getRelativePathInsideWorktree(worktreePath, filePath)
  if (!relativePath || !worktreeId || (connectionId && target.kind !== 'environment')) {
    return null
  }
  return callRuntimeRpc<RuntimeReadableFileContent>(target, 'files.readDocPreview', undefined, {
    background: true,
    expectedEnvironmentPairingRevision: context.expectedEnvironmentPairingRevision,
    paramsForStatus: (status) => {
      if (
        target.kind === 'environment' &&
        !status?.capabilities?.includes(FILE_PASSIVE_SOURCE_CAPABILITY)
      ) {
        throw new Error('Worktree-scoped previews require a newer Orca server')
      }
      return {
        worktree: toRuntimeWorktreeSelector(worktreeId),
        passiveSource: true,
        relativePath,
        entryRelativePath: relativePath,
        implicitRootRelativePath: null,
        authorizedRootRelativePaths: []
      }
    }
  })
}

/** SVG opens as editable markup; hosts send it as image bytes, or as a URL if a viewer asks. */
export async function readRuntimeFileContent(
  args: RuntimeFileReadArgs
): Promise<RuntimeReadableFileContent> {
  if (!isSvgFilePath(args.filePath)) {
    return readRuntimeFileContentAsStored(args)
  }
  const result = await readRuntimeFileContentAsStored({ ...args, pageOversizedBinary: false })
  const markup = result.isBinary && result.content ? decodeSvgBase64(result.content) : null
  if (markup === null) {
    return result
  }
  return {
    content: markup,
    isBinary: false,
    ...(result.fileIdentity ? { fileIdentity: result.fileIdentity } : {})
  }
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
    expectedExternalSshTargetId: context.expectedExternalSshTargetId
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
  pageOversizedBinary,
  wakeWslDistro,
  notebookLimit
}: RuntimeFileReadArgs): Promise<RuntimeReadableFileContent> {
  assertExternalSshReadOwnership(target, connectionId, expectedExternalSshTargetId)
  if (target.kind !== 'environment' || !worktreeId) {
    const readLocal = () =>
      window.api.fs.readFile({
        filePath,
        connectionId,
        includeLocalLogMetadata,
        notebookLimit,
        ...localAccess(connectionId, access),
        ...(wakeWslDistro && !connectionId ? { wakeWslDistro } : {}),
        // A viewer reads images and PDFs by URL; baseline checks keep base64.
        ...(pageOversizedBinary && !connectionId ? { rangePreview: true } : {})
      })
    return !connectionId && access?.kind === 'user-file'
      ? withUncHostConfirmation(readLocal, { stickyCancel: true })
      : readLocal()
  }
  // Why: decided synchronously so ordinary reads pin their pairing without an extra await.
  if (isHostFileOutsideWorkspaces({ filePath, relativePath, grantId: terminalArtifactGrantId })) {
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

  return readRemoteFileContent(
    { target, worktree: address.worktreeSelector, relativePath: address.relativePath },
    { pageOversizedBinary: pageOversizedBinary === true }
  )
}

export async function readRuntimeFilePreview(
  context: RuntimeFileOperationArgs,
  filePath: string,
  access?: LocalFileAccess,
  options?: { preferBinaryBytes?: boolean }
): Promise<RendererRuntimeFilePreviewResult> {
  assertExternalSshReadOwnership(
    context.target,
    context.connectionId,
    context.expectedExternalSshTargetId
  )
  const remoteArgs = getRemoteFileArgs(context, filePath)
  const { target: runtimeTarget, worktreeId } = context
  // Paired-server chat attachments live outside worktrees; the owning server reads them.
  if (
    !remoteArgs &&
    runtimeTarget.kind === 'environment' &&
    isAgentSessionAttachmentStorePath(filePath)
  ) {
    return readRuntimeAttachmentPreview(
      runtimeTarget,
      filePath,
      context.expectedEnvironmentPairingRevision
    )
  }
  if (!remoteArgs) {
    if (access?.kind === 'chat-image' && runtimeTarget.kind === 'environment' && worktreeId) {
      return readHostFilePreview({
        target: runtimeTarget,
        worktreeId,
        absolutePath: filePath,
        expectedEnvironmentPairingRevision: context.expectedEnvironmentPairingRevision
      })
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
  return readRemoteFilePreview(
    {
      target: remoteArgs.target,
      worktree: remoteArgs.worktreeSelector,
      relativePath: remoteArgs.relativePath,
      expectedEnvironmentPairingRevision: context.expectedEnvironmentPairingRevision
    },
    { pageOversized: true, preferBinaryBytes: options?.preferBinaryBytes }
  )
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
