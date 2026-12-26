import { Maximize2, Minimize2 } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useOptionalShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { withShortcutHint } from '@/lib/keyboard/with-shortcut-hint'
import { appStoreActions } from '@/store/actions'

type TabGroupMaximizeButtonProps = {
  worktreeId: string
  groupId: string
  isMaximized: boolean
}

/** One-click header toggle to zoom a split group over the workspace or restore the split. */
export function TabGroupMaximizeButton({
  worktreeId,
  groupId,
  isMaximized
}: TabGroupMaximizeButtonProps): React.JSX.Element {
  const t = useTranslate()
  const shortcut = useOptionalShortcutLabel('tabGroup.toggleMaximize')
  const label = isMaximized
    ? t('components.tab.group.restoreSplit', 'Restore split')
    : t('components.tab.group.maximizePane', 'Maximize pane')

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-tab-group-maximize-trigger=""
          aria-label={label}
          aria-pressed={isMaximized}
          onClick={(event) => {
            event.stopPropagation()
            appStoreActions.toggleTabGroupMaximize(worktreeId, groupId)
          }}
          className={cn(
            'my-auto flex size-6 shrink-0 items-center justify-center rounded-md transition-[color,background-color,transform] duration-150 ease-out active:scale-95 motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
            isMaximized
              ? 'bg-accent/60 text-foreground hover:bg-accent/80'
              : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground'
          )}
        >
          {isMaximized ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {withShortcutHint(label, shortcut)}
      </TooltipContent>
    </Tooltip>
  )
}
