import type React from 'react'
import { FilePlus, FolderPlus, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { useFileExplorerInlineInput } from '../mutations/useFileExplorerInlineInput'

function CreateButton({
  icon: Icon,
  label,
  enabled,
  onClick
}: {
  icon: LucideIcon
  label: string
  enabled: boolean
  onClick: () => void
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className={cn(
            'text-muted-foreground hover:text-foreground',
            !enabled && 'cursor-not-allowed'
          )}
          aria-label={label}
          aria-disabled={!enabled}
          // Native disabled buttons suppress Radix tooltip triggers in Chromium.
          // Block mousedown focus so a disabled click doesn't blur the inline input.
          onMouseDown={(event) => {
            if (!enabled) {
              event.preventDefault()
            }
          }}
          onClick={(event) => {
            if (!enabled) {
              event.preventDefault()
              return
            }
            onClick()
          }}
        >
          <Icon className="size-3" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

/** New File and New Folder at the shown root; `createRoot` is null while nothing can be created. */
export function FileExplorerCreateButtons({
  createRoot,
  displayDepth,
  inlineInputState: { inlineInput, startNew }
}: {
  createRoot: string | null
  displayDepth: number
  inlineInputState: Pick<ReturnType<typeof useFileExplorerInlineInput>, 'inlineInput' | 'startNew'>
}): React.JSX.Element {
  const t = useTranslate()
  // An open inline input also disables them: a focusable button would blur the input and dismiss it.
  const enabled = createRoot !== null && !inlineInput
  const create = (type: 'file' | 'folder'): void => {
    if (createRoot !== null) {
      startNew(type, createRoot, displayDepth)
    }
  }
  return (
    <>
      <CreateButton
        icon={FilePlus}
        label={t('auto.components.right.sidebar.FileExplorerBackgroundMenu.21fe46ed36', 'New File')}
        enabled={enabled}
        onClick={() => create('file')}
      />
      <CreateButton
        icon={FolderPlus}
        label={t(
          'auto.components.right.sidebar.FileExplorerBackgroundMenu.3b5e2dcb8d',
          'New Folder'
        )}
        enabled={enabled}
        onClick={() => create('folder')}
      />
    </>
  )
}
