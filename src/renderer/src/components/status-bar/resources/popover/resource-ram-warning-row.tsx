import type React from 'react'
import { appStoreActions } from '@/store/actions'
import type { Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'
import { TERMINAL_RAM_WARNING_CHOICES_MB } from '../resource-ram-pressure'

export function ResourceRamWarningRow({
  terminalMemoryLabel,
  ramOverWarning,
  ramWarningMb,
  t
}: {
  terminalMemoryLabel: string | null
  ramOverWarning: boolean
  ramWarningMb: number
  t: Translate
}): React.JSX.Element | null {
  if (terminalMemoryLabel === null) {
    return null
  }
  const label = (mb: number): string =>
    mb === 0 ? t('resourceManager.ramWarningOff', 'Off') : `${Math.round(mb / 102.4) / 10} GB`
  const choices = TERMINAL_RAM_WARNING_CHOICES_MB.includes(ramWarningMb)
    ? TERMINAL_RAM_WARNING_CHOICES_MB
    : [...TERMINAL_RAM_WARNING_CHOICES_MB, ramWarningMb]
  return (
    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-1.5 text-[11px]">
      <span
        role={ramOverWarning ? 'status' : undefined}
        className={cn(
          'tabular-nums',
          ramOverWarning ? 'text-status-warning-text' : 'text-muted-foreground'
        )}
      >
        {t('resourceManager.terminalMemory', 'Terminals and daemon: {{memory}}', {
          memory: terminalMemoryLabel
        })}
      </span>
      <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-muted-foreground">
        {t('resourceManager.ramWarnAbove', 'Warn above')}
        <Select
          value={String(ramWarningMb)}
          onValueChange={(value) =>
            void appStoreActions.updateSettings({ terminalRamWarningMb: Number(value) })
          }
        >
          <SelectTrigger size="sm" aria-label={t('resourceManager.ramWarnAbove', 'Warn above')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            {choices.map((mb) => (
              <SelectItem key={mb} value={String(mb)}>
                {label(mb)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </span>
    </div>
  )
}
