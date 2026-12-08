import { isChatAttachmentStorePath } from '../../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'
import type { RuntimeNativeChatFileContext } from '../../../../../src/shared/native-chat/file-access/native-chat-file-context'
import type { RuntimeTerminalPathResolution } from '../../../../../src/shared/terminal/runtime-terminal-file-path'
import { splitFilePathLineSuffix } from '../../../components/markdown/links/markdown-file-path-detection'
import { terminalArtifactPathResolve } from '../../../files/preview/mobile-file-preview-operations'
import type { ShareableFile } from '../../../platform/file-sharing/file-sharer-contract'
import type { UnvalidatedRpcRequestPort } from '../../../transport/rpc/unvalidated-rpc-request-port'

/** Why a chat file link has nothing to download; `refused` carries the host's own words. */
export class MobileNativeChatFileNotShareableError extends Error {
  constructor(
    readonly reason: 'missing' | 'folder' | 'refused',
    message?: string
  ) {
    super(message ?? reason)
    this.name = 'MobileNativeChatFileNotShareableError'
  }
}

/** Names a chat file link's target for the share verb, resolved by the host as a tap resolves it. */
export async function resolveMobileNativeChatShareableFile(options: {
  client: UnvalidatedRpcRequestPort
  worktreeId: string
  pathText: string
  cwd?: string
  nativeChatContext: RuntimeNativeChatFileContext | null
  structuredAttachments: boolean
}): Promise<ShareableFile> {
  if (options.structuredAttachments && isChatAttachmentStorePath(options.pathText)) {
    return { attachmentPath: options.pathText }
  }
  const response = await terminalArtifactPathResolve.request(
    options.client,
    {
      worktree: `id:${options.worktreeId}`,
      pathText: splitFilePathLineSuffix(options.pathText).path,
      crossWorkspace: true,
      ...(options.cwd?.trim() ? { cwd: options.cwd } : {}),
      ...(options.nativeChatContext ? { nativeChatContext: options.nativeChatContext } : {})
    },
    { timeoutMs: 10_000 }
  )
  if (!response.ok) {
    throw new MobileNativeChatFileNotShareableError('refused', response.error.message)
  }
  const accepted = terminalArtifactPathResolve.interpret(response)
  if (!accepted.accepted) {
    throw new MobileNativeChatFileNotShareableError('missing')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Preserve the established response shape at this boundary.
  const resolved = accepted.value as RuntimeTerminalPathResolution
  if (!resolved.exists) {
    throw new MobileNativeChatFileNotShareableError('missing')
  }
  if (resolved.isDirectory) {
    throw new MobileNativeChatFileNotShareableError('folder')
  }
  if (resolved.openTarget?.kind === 'unsupported') {
    throw new MobileNativeChatFileNotShareableError('refused', resolved.openTarget.reason)
  }
  const worktreeId = resolved.worktree?.trim() || options.worktreeId
  if (resolved.openTarget?.kind === 'absolute-file') {
    return {
      worktreeId,
      absolutePath: resolved.openTarget.absolutePath,
      grantId: resolved.openTarget.grantId
    }
  }
  const relativePath =
    resolved.openTarget?.kind === 'worktree-file'
      ? resolved.openTarget.relativePath
      : resolved.relativePath
  if (!relativePath) {
    throw new MobileNativeChatFileNotShareableError('missing')
  }
  return { worktreeId, relativePath }
}
