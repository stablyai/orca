import React from 'react'
import { Copy } from 'lucide-react'
import { dirname } from '@/lib/path'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { FileExplorerRowContextMenu } from '../panel/file-explorer-row-context-menu'
import type { TreeNode } from '../tree/file-explorer-types'
import type { NameMatchRowActions } from './use-name-match-row-actions'

const noop = (): void => {}

export function CopyPathMenu({
  children,
  copyValue,
  label
}: {
  children: React.ReactElement
  copyValue: string
  label: string
}): React.JSX.Element {
  const [menuOpen, setMenuOpen] = React.useState(false)
  return (
    <ContextMenu onOpenChange={setMenuOpen}>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      {menuOpen ? (
        <ContextMenuContent>
          <ContextMenuItem onClick={() => window.api.ui.writeClipboardText(copyValue)}>
            <Copy className="size-3.5" />
            {label}
          </ContextMenuItem>
        </ContextMenuContent>
      ) : null}
    </ContextMenu>
  )
}

export function NameMatchContextMenu({
  children,
  node,
  rowActions,
  onMenuClosed
}: {
  children: React.ReactElement
  node: TreeNode
  rowActions: NameMatchRowActions
  onMenuClosed: () => void
}): React.JSX.Element {
  const [menuOpen, setMenuOpen] = React.useState(false)
  return (
    <ContextMenu
      onOpenChange={(open) => {
        setMenuOpen(open)
        if (!open) {
          onMenuClosed()
        }
      }}
    >
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      {menuOpen ? (
        <FileExplorerRowContextMenu
          node={node}
          isExpanded={false}
          deleteShortcutLabel={rowActions.deleteShortcutLabel}
          connectionId={rowActions.connectionId}
          runtimeDownloadContext={rowActions.runtimeDownloadContext}
          canOpenInOrcaBrowser={rowActions.canOpenInOrcaBrowser(node.path)}
          canCollapseFolderSubtree={false}
          targetDir={dirname(node.path)}
          targetDepth={node.depth}
          selectionSize={1}
          onViewFile={() => rowActions.open(node, false)}
          onCopyPaths={(pathKind) => rowActions.copyPaths(node, pathKind)}
          onStartNew={rowActions.startNew}
          onStartRename={rowActions.startRename}
          onDuplicate={rowActions.duplicate}
          onAddFolderAsProject={noop}
          canAddAsProject={false}
          onOpenInTerminal={noop}
          onRequestDelete={() => rowActions.requestDelete(node)}
          onCollapseFolderSubtree={noop}
          onFindInFolder={noop}
        />
      ) : null}
    </ContextMenu>
  )
}
