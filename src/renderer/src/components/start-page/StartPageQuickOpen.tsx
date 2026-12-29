import { FilePlus, Globe, TerminalSquare } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { StartPageComposerProps } from '@/lib/workspace/creation/start-page-composer-props'

export function StartPageQuickOpen({
  disabled,
  onOpen
}: NonNullable<StartPageComposerProps['quickOpen']>): React.JSX.Element {
  const t = useTranslate()
  const items = [
    { tab: 'terminal', icon: TerminalSquare, label: t('startPage.openTerminal', 'Open terminal') },
    { tab: 'browser', icon: Globe, label: t('startPage.openBrowser', 'Open browser') },
    { tab: 'file', icon: FilePlus, label: t('startPage.newFile', 'New file') }
  ] as const
  return (
    <div className="flex shrink-0 items-center gap-2 pr-1">
      {items.map(({ tab, icon: Icon, label }) => (
        <Tooltip key={tab}>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              data-start-page-open={tab}
              aria-label={label}
              disabled={disabled}
              onClick={() => onOpen(tab)}
              className="text-muted-foreground pointer-coarse:size-11"
            >
              <Icon className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {label}
          </TooltipContent>
        </Tooltip>
      ))}
    </div>
  )
}
