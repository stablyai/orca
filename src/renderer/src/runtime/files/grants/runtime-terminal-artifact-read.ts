import { CLIPBOARD_IMAGE_MAX_SOURCE_BYTES } from '#shared/clipboard/clipboard-image'
import { filePreviewForPath } from '#shared/file-preview/file-preview-kind'
import type { RendererRuntimeFilePreviewResult } from '../reads/runtime-paged-file-read'
import { readRemoteChatImage, type ChatImageRead } from '../reads/runtime-chat-image-pieces'
import type { RuntimeReadableFileContent } from '../runtime-file-client-types'
import { readRemoteFileContent } from '../reads/runtime-remote-file-content'
import { remoteWriteTooLargeError } from '../mutations/runtime-file-mutation-client'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import { chatScratchFileAddress } from '../addressing/runtime-chat-scratch-file-address'
import {
  acquireTerminalArtifactGrant,
  isRenewableGrantError,
  pinTerminalArtifactGrantTarget,
  renewRestoredHostFileGrant,
  renewTerminalArtifactGrant,
  TERMINAL_ARTIFACT_WRITE_MAX_BYTES,
  type TerminalArtifactGrantTarget
} from './runtime-terminal-artifact-grant'

type GrantReadOptions = { chatImage: ChatImageRead } | { pageOversizedBinary: boolean }

export async function readHostFilePreview(
  unpinned: TerminalArtifactGrantTarget,
  chatImage: ChatImageRead
): Promise<RendererRuntimeFilePreviewResult> {
  const pinned = pinTerminalArtifactGrantTarget(unpinned)
  const granted = await acquireTerminalArtifactGrant(pinned)
  if (!granted) {
    throw new Error(`File not found on its host: ${pinned.absolutePath}`)
  }
  return readRuntimeTerminalArtifactContent(
    { ...pinned, ...granted },
    filePreviewForPath(granted.absolutePath)?.kind === 'image'
      ? { chatImage }
      : { pageOversizedBinary: false }
  )
}

/** A granted host file, or a restored tab's absolute host path (grants are never persisted). */
export function isHostFileOutsideWorkspaces(args: {
  filePath: string
  relativePath?: string
  grantId?: string
}): boolean {
  return Boolean(
    args.grantId ?? (args.relativePath === args.filePath && !chatScratchFileAddress(args.filePath))
  )
}

export async function readHostFileOutsideWorkspaces(args: {
  target: TerminalArtifactGrantTarget['target']
  worktreeId: string
  filePath: string
  relativePath?: string
  grantId?: string
  expectedEnvironmentPairingRevision?: number
  pageOversizedBinary: boolean
}): Promise<RuntimeReadableFileContent> {
  const pinned = pinTerminalArtifactGrantTarget({
    target: args.target,
    worktreeId: args.worktreeId,
    absolutePath: args.filePath,
    expectedEnvironmentPairingRevision: args.expectedEnvironmentPairingRevision
  })
  const grantId = args.grantId ?? (await renewRestoredHostFileGrant(pinned))
  return readRuntimeTerminalArtifactContent(
    { ...pinned, grantId },
    { pageOversizedBinary: args.pageOversizedBinary }
  )
}

/** Reads a host file outside every workspace through its grant, renewing a lapsed or stale one. */
async function readRuntimeTerminalArtifactContent(
  unpinned: TerminalArtifactGrantTarget & { grantId: string; byteLength?: number },
  options: GrantReadOptions
): Promise<RuntimeReadableFileContent> {
  const args = pinTerminalArtifactGrantTarget(unpinned)
  try {
    return await readThroughGrant(args, options)
  } catch (error) {
    if (!isRenewableGrantError(error)) {
      throw error
    }
  }
  // Why: a file changed on its host stales the tab's grant; Reload and Compare must still read it.
  const renewed = await renewTerminalArtifactGrant(args)
  if (!renewed) {
    throw new Error(`File not found on its host: ${args.absolutePath}`)
  }
  const content = await readThroughGrant(
    { ...args, grantId: renewed.grantId, byteLength: renewed.byteLength },
    options
  )
  return renewed.readOnly ? { ...content, readOnly: true } : content
}

async function readThroughGrant(
  args: TerminalArtifactGrantTarget & { grantId: string; byteLength?: number },
  options: GrantReadOptions
): Promise<RuntimeReadableFileContent> {
  const address = {
    target: args.target,
    worktree: toRuntimeWorktreeSelector(args.worktreeId),
    grantId: args.grantId,
    absolutePath: args.absolutePath,
    expectedEnvironmentPairingRevision: args.expectedEnvironmentPairingRevision
  }
  if ('chatImage' in options) {
    // The image cache needs bytes, while editor previews can stream a media URL.
    const chatImage = { ...options.chatImage, byteLength: args.byteLength }
    return readRemoteChatImage(address, chatImage, CLIPBOARD_IMAGE_MAX_SOURCE_BYTES)
  }
  const content = await readRemoteFileContent(address, options)
  return {
    ...content,
    terminalArtifactGrantId: args.grantId,
    ...(grantCanSave(content) ? {} : { readOnly: true as const })
  }
}

/** A grant saves only text within one write; a larger or binary file opens read-only. */
function grantCanSave(content: RuntimeReadableFileContent): boolean {
  // Why the length first: UTF-8 never takes fewer bytes than UTF-16 units, so long text skips encoding.
  return (
    !content.isBinary &&
    content.content.length <= TERMINAL_ARTIFACT_WRITE_MAX_BYTES &&
    new TextEncoder().encode(content.content).byteLength <= TERMINAL_ARTIFACT_WRITE_MAX_BYTES &&
    // Why: escaping can push smaller text past the one request a grant saves in.
    remoteWriteTooLargeError(content.content) === null
  )
}
