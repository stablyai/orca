import { Smartphone } from 'lucide-react'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { AUTO_RESTORE_FIT_OPTIONS, autoRestoreValueFromMs } from './mobile-auto-restore-options'
import { useTranslate } from '@/i18n/use-translate'

type MobileAutoRestoreFitSectionProps = {
  autoRestoreFitMs: number | null
  onAutoRestoreFitChange: (ms: number | null) => void
}

export function MobileAutoRestoreFitSection({
  autoRestoreFitMs,
  onAutoRestoreFitChange
}: MobileAutoRestoreFitSectionProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <div>
      <div className="mb-3 flex items-center gap-2">
        <Smartphone className="size-4 text-muted-foreground" />
        <span className="text-sm font-medium">
          {t('auto.components.settings.MobilePane.ee56f1c7e4', 'When you leave the mobile app')}
        </span>
      </div>
      <p className="text-muted-foreground mb-3 text-xs">
        {t(
          'auto.components.settings.MobilePane.5e2c7a1f84',
          "While you're using a terminal on your phone, Orca shrinks it to fit your phone screen. When you close the app or switch away, this controls whether it stays at phone size (so interactive CLI tools don't reflow) or resizes back to your desktop. You can always use Restore or Restore all on the banner to resize manually."
        )}
      </p>
      <Select
        value={autoRestoreValueFromMs(autoRestoreFitMs)}
        onValueChange={(v) => {
          const opt = AUTO_RESTORE_FIT_OPTIONS.find((o) => o.value === v)
          if (!opt) {
            return
          }
          onAutoRestoreFitChange(opt.ms)
        }}
      >
        <SelectTrigger
          size="sm"
          className="min-w-[220px] group-data-[compact]/settings-shell:min-w-[min(220px,100%)]"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {AUTO_RESTORE_FIT_OPTIONS.map((opt) => (
            <SelectItem key={opt.value} value={opt.value}>
              {opt.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}
