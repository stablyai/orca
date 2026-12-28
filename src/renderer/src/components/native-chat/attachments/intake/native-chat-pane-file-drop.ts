import type { AttachmentInsertion } from '../../composer/editor/native-chat-composer-input'
import type { NativeChatComposerAttachments } from '../chips/native-chat-composer-attachment-contract'
import { hasWorkspaceFileDragType } from '@/lib/files/drop/workspace-file-drag'
import {
  hasNativeFileDragTypes,
  NATIVE_FILE_DROP_MAX_PATHS
} from '#shared/file-import/native-file-drop'
import { isAgentInlineImageMimeType } from '#shared/native-chat/input/composer/agent-inline-image-types'
import {
  type DroppedPathConsumer,
  OS_FILE_DROP_OWNER_ATTRIBUTE
} from '../../../../../../shared/file-import/native-file-drop-preparation'

/** Workspace files use composer handlers; OS files use the pane’s native file owner. */
export type NativeChatPaneDragKind = 'os' | 'workspace'

/** File managers can also advertise text/uri-list. During hover only MIME hints are available. */
export function draggedImageCount(items?: DataTransferItemList): number {
  if (!items) {
    return 0
  }
  let count = 0
  for (let index = 0; index < items.length; index++) {
    const item = items[index]
    if (item.kind !== 'file') {
      continue
    }
    if (
      !isAgentInlineImageMimeType(item.type) &&
      !['image/heic', 'image/heif', 'image/tiff'].includes(item.type)
    ) {
      return 0
    }
    if (++count > NATIVE_FILE_DROP_MAX_PATHS) {
      return 0
    }
  }
  return count
}

export type NativeChatPaneDragEvent = {
  currentTarget: { contains: (node: Node | null) => boolean }
  target?: EventTarget | null
  dataTransfer: Pick<DataTransfer, 'types'>
  relatedTarget: EventTarget | null
}

export type CapturedNativeChatDropOptions = {
  storedChatImagePaths?: readonly string[]
  onImageReserved?: (id: string) => void
}

export type CapturedNativeChatDrop = ((
  paths: string[],
  options?: CapturedNativeChatDropOptions
) => Promise<void>) & {
  insertion?: AttachmentInsertion
  preparationConsumer?: DroppedPathConsumer
}

export type NativeChatPaneDropClaim = {
  scopeEditor?: NativeChatComposerAttachments['scopeEditor']
  imageSlot?: boolean
  focusScopeKey?: string
  destinationKey: string
  captureExternalDrop: () => CapturedNativeChatDrop
  /** A guarded composer refuses the drop, so the pane must not invite one. */
  disabled: boolean
  onDragOverCapture: (event: React.DragEvent<HTMLDivElement>) => void
  onDropCapture: (event: React.DragEvent<HTMLDivElement>) => void
}

export function nativeChatPaneDragKind(
  dataTransfer: Pick<DataTransfer, 'types'> | null
): NativeChatPaneDragKind | null {
  if (!dataTransfer) {
    return null
  }
  if (hasWorkspaceFileDragType(dataTransfer)) {
    return 'workspace'
  }
  return hasNativeFileDragTypes(dataTransfer.types) ? 'os' : null
}

/** Crossing child boundaries must not end pane hover state. */
export function movedWithinDropSurface(event: NativeChatPaneDragEvent): boolean {
  const enteredNode = event.relatedTarget
  return enteredNode instanceof Node && event.currentTarget.contains(enteredNode)
}

function overNestedOwner(event: NativeChatPaneDragEvent): boolean {
  const owner =
    event.target instanceof Element
      ? event.target.closest(`[${OS_FILE_DROP_OWNER_ATTRIBUTE}]`)
      : null
  return owner !== null && owner !== event.currentTarget
}

/** Preserve workspace-file provenance; OS drops use the nearest native owner. */
export function makeNativeChatPaneFileDropHandlers(host: {
  getClaim: (event: NativeChatPaneDragEvent) => NativeChatPaneDropClaim | null
  hover: (claim: NativeChatPaneDropClaim, event: DragEvent) => void
  clearHover: () => void
}): {
  onDragEnterCapture: (event: React.DragEvent<HTMLDivElement>) => void
  onDragLeaveCapture: (event: React.DragEvent<HTMLDivElement>) => void
  onDragOverCapture: (event: React.DragEvent<HTMLDivElement>) => void
  onDropCapture: (event: React.DragEvent<HTMLDivElement>) => void
} {
  const updateHover = (event: React.DragEvent<HTMLDivElement>): void => {
    const claim = host.getClaim(event)
    if (
      !claim ||
      claim.disabled ||
      overNestedOwner(event) ||
      !nativeChatPaneDragKind(event.dataTransfer)
    ) {
      host.clearHover()
      return
    }
    host.hover(claim, event.nativeEvent)
  }

  return {
    onDragEnterCapture: updateHover,
    onDragOverCapture(event) {
      updateHover(event)
      if (nativeChatPaneDragKind(event.dataTransfer) === 'workspace') {
        host.getClaim(event)?.onDragOverCapture(event)
      }
    },
    onDragLeaveCapture(event) {
      if (!movedWithinDropSurface(event)) {
        host.clearHover()
      }
    },
    onDropCapture(event) {
      // Keep the slot in place until the native owner has measured the drop.
      if (
        event.isTrusted &&
        nativeChatPaneDragKind(event.dataTransfer) === 'os' &&
        !overNestedOwner(event) &&
        host.getClaim(event)?.disabled === false
      ) {
        return
      }
      host.clearHover()
      if (nativeChatPaneDragKind(event.dataTransfer) === 'workspace') {
        host.getClaim(event)?.onDropCapture(event)
      }
    }
  }
}
