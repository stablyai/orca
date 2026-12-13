import type React from 'react'
import { Copy } from 'lucide-react'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { preventSecondaryMenuSelection } from '@/components/ui/prevent-secondary-menu-selection'

export function CopyPathMenu({
  children,
  copyValue,
  label
}: {
  children: React.ReactElement
  copyValue: string
  label: string
}): React.JSX.Element {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent onPointerUpCapture={preventSecondaryMenuSelection}>
        <ContextMenuItem onClick={() => window.api.ui.writeClipboardText(copyValue)}>
          <Copy className="size-3.5" />
          {label}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
