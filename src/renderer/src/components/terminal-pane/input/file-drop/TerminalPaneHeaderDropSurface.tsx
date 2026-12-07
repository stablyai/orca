import type { ComponentProps } from 'react'
import { hasWorkspaceFileDragType } from '@/lib/files/drop/workspace-file-drag'
import { handleInternalTerminalFileDrop } from './terminal-drop-handler'
import {
  useTerminalPaneFileDropOwner,
  type TerminalPaneFileDropOwnerArgs
} from './use-terminal-pane-file-drop-owner'

export function TerminalPaneHeaderDropSurface({
  destination,
  ...props
}: ComponentProps<'div'> & { destination: TerminalPaneFileDropOwnerArgs }): React.JSX.Element {
  const attach = useTerminalPaneFileDropOwner(destination)
  return (
    <div
      {...props}
      ref={attach}
      onDragOver={(event) => {
        if (hasWorkspaceFileDragType(event.dataTransfer)) {
          event.preventDefault()
          event.dataTransfer.dropEffect = 'copy'
        }
      }}
      onDrop={(event) => {
        if (!hasWorkspaceFileDragType(event.dataTransfer)) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        const manager = destination.managerRef.current
        if (!manager) {
          return
        }
        void handleInternalTerminalFileDrop({
          ...destination,
          manager,
          paneTransports: destination.paneTransportsRef.current,
          dataTransfer: event.dataTransfer,
          altKey: event.altKey,
          paneLeafId: destination.pane.leafId
        })
      }}
    />
  )
}
