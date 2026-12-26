import type { AttachmentInsertion } from '../../composer/editor/native-chat-composer-input'
import { hasWorkspaceFileDragType } from '@/lib/files/drop/workspace-file-drag'
import { hasNativeFileDragTypes } from '../../../../../../shared/file-import/native-file-drop'
import {
  type DroppedPathConsumer,
  OS_FILE_DROP_OWNER_ATTRIBUTE
} from '../../../../../../shared/file-import/native-file-drop-preparation'

/** Workspace files use composer handlers; OS files use the pane’s native file owner. */
export type NativeChatPaneDragKind = 'os' | 'workspace'

export type NativeChatPaneDragEvent = {
  currentTarget: { contains: (node: Node | null) => boolean }
  target?: EventTarget | null
  dataTransfer: Pick<DataTransfer, 'types'>
  relatedTarget: EventTarget | null
}

export type CapturedNativeChatDropOptions = {
  storedChatImagePaths?: readonly string[]
}

export type CapturedNativeChatDrop = ((
  paths: string[],
  options?: CapturedNativeChatDropOptions
) => Promise<void>) & {
  insertion?: AttachmentInsertion
  preparationConsumer?: DroppedPathConsumer
}

export type NativeChatPaneDropClaim = {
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
  setDragActive: (active: boolean) => void
}): {
  onDragEnterCapture: (event: React.DragEvent<HTMLDivElement>) => void
  onDragLeaveCapture: (event: React.DragEvent<HTMLDivElement>) => void
  onDragOverCapture: (event: React.DragEvent<HTMLDivElement>) => void
  onDropCapture: (event: React.DragEvent<HTMLDivElement>) => void
} {
  const showsDropTarget = (event: NativeChatPaneDragEvent): boolean => {
    const kind = nativeChatPaneDragKind(event.dataTransfer)
    if (kind === null || overNestedOwner(event)) {
      return false
    }
    const claim = host.getClaim(event)
    return claim !== null && !claim.disabled
  }

  return {
    onDragEnterCapture(event) {
      if (showsDropTarget(event)) {
        host.setDragActive(true)
      }
    },
    onDragOverCapture(event) {
      if (showsDropTarget(event)) {
        host.setDragActive(true)
      } else if (overNestedOwner(event)) {
        host.setDragActive(false)
      }
      if (nativeChatPaneDragKind(event.dataTransfer) === 'workspace') {
        host.getClaim(event)?.onDragOverCapture(event)
      }
    },
    onDragLeaveCapture(event) {
      if (nativeChatPaneDragKind(event.dataTransfer) === null || movedWithinDropSurface(event)) {
        return
      }
      host.setDragActive(false)
    },
    onDropCapture(event) {
      host.setDragActive(false)
      if (nativeChatPaneDragKind(event.dataTransfer) === 'workspace') {
        host.getClaim(event)?.onDropCapture(event)
      }
    }
  }
}
