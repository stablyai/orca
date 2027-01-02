import React, { useId } from 'react'
import type { TerminalShortcutPolicy } from '#shared/keybindings/types'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { Terminal } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'

export function ShortcutTerminalPolicyControl({
  terminalShortcutPolicy,
  keywords,
  updateSettings
}: {
  terminalShortcutPolicy: TerminalShortcutPolicy
  keywords?: string[]
  updateSettings: (updates: {
    terminalShortcutPolicy?: TerminalShortcutPolicy
  }) => Promise<void> | void
}): React.JSX.Element {
  const t = useTranslate()
  const labelId = useId()
  return (
    <SearchableSetting
      id="terminal-shortcut-policy"
      title={t(
        'auto.components.settings.ShortcutTerminalPolicyControl.7d81bebd89',
        'Terminal shortcuts'
      )}
      description={t(
        'auto.components.settings.ShortcutTerminalPolicyControl.0f55c6f15c',
        'Choose who handles a shortcut when both Orca and the terminal use it.'
      )}
      keywords={keywords}
      className="flex w-auto max-w-full min-h-0! flex-wrap items-center gap-2 py-0!"
    >
      <span id={labelId} className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Terminal className="size-3.5 shrink-0" />
        {t(
          'auto.components.settings.ShortcutTerminalPolicyControl.7d81bebd89',
          'Terminal shortcuts'
        )}
      </span>
      <Select
        value={terminalShortcutPolicy}
        onValueChange={(value) =>
          void updateSettings({
            terminalShortcutPolicy: value as TerminalShortcutPolicy
          })
        }
      >
        <SelectTrigger density="compact" className="max-w-full" aria-labelledby={labelId}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="orca-first">
            {t('auto.components.settings.ShortcutTerminalPolicyControl.63308571d8', 'Orca first')}
          </SelectItem>
          <SelectItem value="terminal-first">
            {t(
              'auto.components.settings.ShortcutTerminalPolicyControl.0762983d13',
              'Terminal first'
            )}
          </SelectItem>
        </SelectContent>
      </Select>
    </SearchableSetting>
  )
}
