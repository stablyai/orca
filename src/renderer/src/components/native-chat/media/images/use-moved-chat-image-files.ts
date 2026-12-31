import { useContext, useMemo } from 'react'
import { useWslHostHold, type WslHostHold } from '../../../../runtime/hosts/wsl/use-wsl-host-hold'
import type { RuntimeFileOperationArgs } from '../../../../runtime/files/runtime-file-client-types'
import { isCommittedAgentSessionAttachmentPath } from '#shared/agent-session/agent-session-attachments'
import {
  isWslMovedChatPathKnown,
  wslMovedChatPathText
} from '../../links/actions/wsl-moved-chat-folder'
import { NativeChatMarkdownImageOwnerContext } from './native-chat-markdown-image-owner'
import { LOCAL_STAGED_IMAGE_CONTEXT, type ImageRef } from './transcript-image-source'

type ImageContext = RuntimeFileOperationArgs | null | undefined

/**
 * How a chat kept here after its project moved reads its images: those stored with the chat from
 * this computer, the files it names from the WSL host, by the path that host knows.
 */
export function useMovedChatImageFiles(
  readable: readonly ImageRef[],
  enabled: boolean
): {
  images: readonly ImageRef[]
  contextOf: (block: ImageRef, stored: ImageContext) => ImageContext
  hold: WslHostHold | null
  waits: (block: ImageRef) => boolean
  /** Whether a block without a context has none still to come. */
  unreachable: boolean | undefined
} {
  const owner = useContext(NativeChatMarkdownImageOwnerContext)
  const moved = enabled ? owner?.wslMovedFileLinkContext : undefined
  const folder = moved?.wslMove
  const hold = useWslHostHold(moved?.runtimeEnvironmentId ?? null)
  // The viewer follows an open image by its block, so each block keeps one moved copy.
  const copies = useMemo(() => ({ folder, of: new WeakMap<ImageRef, ImageRef>() }), [folder])
  const onHost = (block: ImageRef): ImageRef => {
    if (!folder || !namesProjectFile(block)) {
      return block
    }
    let copy = copies.of.get(block)
    if (!copy) {
      const path = wslMovedChatPathText(block.path, folder)
      copy = path === block.path ? block : { ...block, path }
      copies.of.set(block, copy)
    }
    return copy
  }
  return {
    images: folder ? readable.map(onHost) : readable,
    contextOf: (block, stored) => {
      if (!folder || stored) {
        return stored
      }
      if (!namesProjectFile(block)) {
        return block.path && !block.url?.trim() ? LOCAL_STAGED_IMAGE_CONTEXT : stored
      }
      return hold || !isWslMovedChatPathKnown(block.path, folder)
        ? null
        : (owner?.movedFiles ?? null)
    },
    hold,
    unreachable: owner?.filesUnreachable && hold === null,
    waits: (block) => hold !== null && namesProjectFile(block)
  }
}

function namesProjectFile(block: ImageRef): block is ImageRef & { path: string } {
  return Boolean(
    block.path && !block.url?.trim() && !isCommittedAgentSessionAttachmentPath(block.path)
  )
}
