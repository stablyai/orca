import type { RuntimeFileOperationArgs } from '../../../../runtime/files/runtime-file-client-types'
import { isCommittedAgentSessionAttachmentPath } from '../../../../../../shared/agent-session/agent-session-attachments'
import { wslMovedPathOnHost } from '../../../../store/repos/wsl-moved-chat-host-workspace'
import type { NativeChatMarkdownImageOwner } from './native-chat-markdown-image-owner'
import { LOCAL_STAGED_IMAGE_CONTEXT, type ImageRef } from './transcript-image-source'

type MovedFiles = NonNullable<NativeChatMarkdownImageOwner['movedFiles']>
type MovedImage = { project: MovedFiles['project']; image: ImageRef }

// The viewer follows an open image by its block, so each block keeps one moved copy.
const movedImages = new WeakMap<ImageRef, MovedImage>()

/** A moved chat's image by the path its project's WSL host reads; every other image unchanged. */
export function nativeChatMovedImage(
  block: ImageRef,
  movedFiles: MovedFiles | undefined
): ImageRef {
  const path = movedFiles && !block.url?.trim() ? block.path : undefined
  if (!movedFiles || !path || isCommittedAgentSessionAttachmentPath(path)) {
    return block
  }
  const { project } = movedFiles
  const known = movedImages.get(block)
  if (known?.project === project) {
    return known.image
  }
  const onHost = wslMovedPathOnHost(project, path)
  const image = onHost === null || onHost === path ? block : { ...block, path: onHost }
  movedImages.set(block, { project, image })
  return image
}

/** Sent images stay on this computer with the chat; the files it names are on the host. */
export function nativeChatMovedImageContext(
  block: ImageRef,
  movedFiles: MovedFiles
): RuntimeFileOperationArgs | null {
  const path = block.url?.trim() ? undefined : block.path
  if (path && isCommittedAgentSessionAttachmentPath(path)) {
    return LOCAL_STAGED_IMAGE_CONTEXT
  }
  return path && wslMovedPathOnHost(movedFiles.project, path) === null
    ? null
    : movedFiles.runtimeContext
}
