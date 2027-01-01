import React, { useRef, useState } from 'react'
import { Terminal } from 'lucide-react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

const LazyOpenTerminalMenuContent = lazyWithRetry(
  () =>
    import('./OpenTerminalMenuContent').then((module) => ({
      default: module.OpenTerminalMenuContent
    })),
  { reloadKey: 'open-terminal-menu-content' }
)

const LazyTerminalFolderDialog = lazyWithRetry(
  () =>
    import('./TerminalFolderDialog').then((module) => ({ default: module.TerminalFolderDialog })),
  { reloadKey: 'terminal-folder-dialog' }
)

/** Opens a terminal without a project, on this computer or another host. */
export function OpenTerminalMenu({
  onOpenChange
}: {
  onOpenChange: (open: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [choosingFolder, setChoosingFolder] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const label = t('standaloneTerminal.open', 'Open terminal')
  return (
    <>
      <DropdownMenu
        modal={false}
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          onOpenChange(next)
        }}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger ref={triggerRef} asChild>
              <Button
                variant="ghost-muted"
                size="icon-xs"
                type="button"
                aria-label={label}
                data-workspace-board-preserve-open=""
              >
                <Terminal className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {label}
          </TooltipContent>
        </Tooltip>
        {open ? (
          <React.Suspense fallback={null}>
            <LazyOpenTerminalMenuContent
              openerRef={triggerRef}
              onChooseFolder={() => setChoosingFolder(true)}
            />
          </React.Suspense>
        ) : null}
      </DropdownMenu>
      {choosingFolder ? (
        <React.Suspense fallback={null}>
          <LazyTerminalFolderDialog
            openerRef={triggerRef}
            onClose={() => setChoosingFolder(false)}
          />
        </React.Suspense>
      ) : null}
    </>
  )
}
