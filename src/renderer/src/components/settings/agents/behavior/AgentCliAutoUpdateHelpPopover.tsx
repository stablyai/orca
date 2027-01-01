import { CircleHelp } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'

export function AgentCliAutoUpdateHelpPopover(): React.JSX.Element {
  const t = useTranslate()
  const label = t('agentCliUpdate.autoHelpLabel', 'About agent CLI auto-updates')
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={label}
          className="grid size-4 place-items-center rounded text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[state=open]:bg-muted data-[state=open]:text-foreground"
        >
          <CircleHelp aria-hidden className="size-3" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={6}
        collisionPadding={12}
        aria-label={label}
        className="w-80 max-w-[calc(100vw-2rem)]"
      >
        <div className="space-y-2 p-3 text-xs leading-relaxed text-muted-foreground">
          <div className="space-y-0.5">
            <p className="font-medium text-foreground">
              {t('agentCliUpdate.autoHelpTitle', 'What Auto-update covers')}
            </p>
            <p>
              {t(
                'agentCliUpdate.autoHelpScope',
                'Runs between sessions on macOS and Linux, including paired servers.'
              )}
            </p>
          </div>
          <div className="space-y-0.5">
            <p className="font-medium text-foreground">
              {t('agentCliUpdate.autoHelpDefaultLabel', 'By default')}
            </p>
            <p>{t('agentCliUpdate.autoHelpDefaultBody', 'Native Claude Code installs.')}</p>
          </div>
          <div className="space-y-0.5">
            <p className="font-medium text-foreground">
              {t('agentCliUpdate.autoHelpExplicitLabel', 'After selecting Auto-update')}
            </p>
            <p>
              {t(
                'agentCliUpdate.autoHelpExplicitBody',
                'Also includes verified OpenCode 2 installs, macOS Claude Code app bundles, and Codex installed with npm under ~/.local on Apple silicon Macs.'
              )}
            </p>
          </div>
          <p>
            {t(
              'agentCliUpdate.autoHelpManualNote',
              'Other CLIs, other package-manager installs, and Windows update manually.'
            )}
          </p>
        </div>
      </PopoverContent>
    </Popover>
  )
}
