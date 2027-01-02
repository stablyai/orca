import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'

/** The opt-in worker limit: unticked is no limit (room decides); ticked shows the number. */
export function FleetWorkerLimitField({
  limited,
  onLimitedChange,
  value,
  onChange,
  numberLabel,
  invalid,
  hint
}: {
  limited: boolean
  onLimitedChange: (limited: boolean) => void
  value: string
  onChange: (value: string) => void
  numberLabel: string
  invalid?: boolean
  hint?: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="grid gap-2 text-sm">
      <label className="flex items-start gap-2">
        <Checkbox
          checked={limited}
          onCheckedChange={(checked) => onLimitedChange(checked === true)}
        />
        <span className="grid gap-1">
          <span>{t('fleet.workerLimit.label', 'Limit workers')}</span>
          <span className="text-xs text-muted-foreground">
            {hint ??
              t(
                'fleet.workerLimit.hint',
                'Off: no limit. Work goes here while its RAM, CPU and disk have room for it.'
              )}
          </span>
        </span>
      </label>
      {limited ? (
        <label className="grid gap-1 pl-6">
          <span>{numberLabel}</span>
          <Input
            type="number"
            min={1}
            inputMode="numeric"
            value={value}
            aria-invalid={invalid ? true : undefined}
            onChange={(event) => onChange(event.target.value)}
          />
        </label>
      ) : null}
    </div>
  )
}

/** The limit to save: null when unticked, a whole number from min to max, or undefined when unreadable. */
export function readWorkerLimit(
  limited: boolean,
  text: string,
  max: number,
  min = 1
): number | null | undefined {
  if (!limited) {
    return null
  }
  const value = Number(text.trim())
  return text.trim() !== '' && Number.isInteger(value) && value >= min && value <= max
    ? value
    : undefined
}
