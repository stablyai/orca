import { preventSecondaryMenuSelection } from '@/components/ui/prevent-secondary-menu-selection'
import React, { useEffect } from 'react'
import { ClipboardPaste, FilePlus, FolderPlus } from 'lucide-react'
import { CLOSE_ALL_CONTEXT_MENUS_EVENT } from '@/lib/overlay-interaction/close-all-context-menus'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { focusAfterMenuClose } from './focus-after-menu-close'

/** Targets creation and paste at the displayed directory while keeping workspace operations rooted at the worktree. */
export function FileExplorerBackgroundMenu({
  open,
  onOpenChange,
  point,
  worktreePath,
  displayDepth = 0,
  onStartNew,
  onPaste
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  point: { x: number; y: number }
  displayDepth?: number
  worktreePath: string
  onStartNew: (type: 'file' | 'folder', dir: string, depth: number) => void
  onPaste?: (dir: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  useEffect(() => {
    if (!open) {
      return
    }
    const close = (): void => onOpenChange(false)
    window.addEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, close)
    return () => window.removeEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, close)
  }, [onOpenChange, open])

  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange} modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          aria-hidden
          tabIndex={-1}
          className="pointer-events-none fixed size-px opacity-0"
          style={{ left: point.x, top: point.y }}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        className="w-48"
        sideOffset={0}
        align="start"
        onPointerUpCapture={preventSecondaryMenuSelection}
        onCloseAutoFocus={(e) =>
          focusAfterMenuClose(e, () =>
            document.querySelector<HTMLElement>('[data-orca-explorer-shell]')
          )
        }
      >
        <DropdownMenuItem onSelect={() => onStartNew('file', worktreePath, displayDepth)}>
          <FilePlus />
          {t('auto.components.right.sidebar.FileExplorerBackgroundMenu.21fe46ed36', 'New File')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onStartNew('folder', worktreePath, displayDepth)}>
          <FolderPlus />
          {t('auto.components.right.sidebar.FileExplorerBackgroundMenu.3b5e2dcb8d', 'New Folder')}
        </DropdownMenuItem>
        {onPaste && (
          <DropdownMenuItem onSelect={() => onPaste(worktreePath)}>
            <ClipboardPaste />
            {t('fileExplorer.paste', 'Paste')}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
