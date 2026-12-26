import { useTranslate } from '@/i18n/use-translate'
import { Switch } from '@/components/ui/switch'

type TerminalQuickCommandAppendEnterSwitchProps = {
  appendEnter: boolean
  onToggle: () => void
  compact?: boolean
}

export function TerminalQuickCommandAppendEnterSwitch({
  appendEnter,
  onToggle,
  compact = false
}: TerminalQuickCommandAppendEnterSwitchProps): React.JSX.Element {
  const t = useTranslate()
  if (compact) {
    return (
      <label className="flex min-w-0 cursor-pointer items-center gap-2">
        <Switch
          checked={appendEnter}
          aria-label={t(
            'auto.components.terminal.quick.commands.TerminalQuickCommandAppendEnterSwitch.e4e5fed3b3',
            'Toggle append Enter'
          )}
          onCheckedChange={onToggle}
        />
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-xs [overflow-wrap:anywhere]">
          <span className="font-medium">
            {t(
              'auto.components.terminal.quick.commands.TerminalQuickCommandAppendEnterSwitch.5fa607d807',
              'Append Enter'
            )}
          </span>
          <span className="text-muted-foreground">
            {appendEnter
              ? t('terminal.quick.runHere', 'Run immediately in the current terminal.')
              : t(
                  'terminal.quick.insertHere',
                  'Insert in the current terminal and wait for Enter.'
                )}
          </span>
        </span>
      </label>
    )
  }

  return (
    <div className="flex items-start justify-between gap-4">
      <div className="space-y-0.5">
        <div className="text-sm font-medium">
          {t(
            'auto.components.terminal.quick.commands.TerminalQuickCommandAppendEnterSwitch.5fa607d807',
            'Append Enter'
          )}
        </div>
        <div className="text-xs text-muted-foreground">
          {t(
            'auto.components.terminal.quick.commands.TerminalQuickCommandAppendEnterSwitch.c936c2d6d2',
            'Submit immediately instead of only inserting text.'
          )}
        </div>
      </div>
      <Switch
        checked={appendEnter}
        aria-label={t(
          'auto.components.terminal.quick.commands.TerminalQuickCommandAppendEnterSwitch.e4e5fed3b3',
          'Toggle append Enter'
        )}
        onCheckedChange={onToggle}
      />
    </div>
  )
}
