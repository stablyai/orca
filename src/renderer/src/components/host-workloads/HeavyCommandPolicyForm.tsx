import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import type { HeavyCommandPolicy } from '../../../../shared/host-workloads/heavy-command-types'
import { Input } from '../ui/input'
import { Button } from '../ui/button'
import { Switch } from '../ui/switch'
import { useTranslate } from '@/i18n/use-translate'

type NumericField = Exclude<keyof HeavyCommandPolicy, 'revision' | 'enabled'>
const GIB = 1024 ** 3

export function HeavyCommandPolicyForm({
  value,
  busy,
  disabled,
  onSave
}: {
  value: HeavyCommandPolicy
  busy: boolean
  disabled: boolean
  onSave: (value: HeavyCommandPolicy) => Promise<boolean>
}): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState<HeavyCommandPolicy | null>(null)
  const [inputs, setInputs] = useState<Partial<Record<NumericField, string>>>({})
  const policy = draft ?? value
  const fields = [
    {
      key: 'maxConcurrent' as const,
      label: t('heavyCommands.concurrent', 'Concurrent commands'),
      min: 1,
      max: 8,
      unit: 1
    },
    {
      key: 'workerLimit' as const,
      label: t('heavyCommands.workers', 'Default workers per command'),
      min: 1,
      max: 8,
      unit: 1
    },
    {
      key: 'minimumAvailableMemoryBytes' as const,
      label: t('heavyCommands.memory', 'Keep memory available (GiB)'),
      min: 0,
      max: 1024,
      unit: GIB
    },
    {
      key: 'minimumFreeDiskBytes' as const,
      label: t('heavyCommands.disk', 'Keep disk space free (GiB)'),
      min: 0,
      max: 1024 * 1024,
      unit: GIB
    },
    {
      key: 'nodeHeapMiB' as const,
      label: t('heavyCommands.heap', 'Default Node heap per command (MiB)'),
      min: 256,
      max: 65536,
      unit: 1
    }
  ]
  const invalid = (field: (typeof fields)[number]): boolean => {
    const raw = inputs[field.key]
    return (
      raw !== undefined &&
      (raw.trim() === '' ||
        !Number.isFinite(Number(raw)) ||
        Number(raw) < field.min ||
        Number(raw) > field.max ||
        (field.unit === 1 && !Number.isInteger(Number(raw))))
    )
  }
  const hasInvalid = fields.some(invalid)
  const save = async (): Promise<void> => {
    if (!draft || hasInvalid || disabled || busy) {
      return
    }
    if (await onSave(draft)) {
      setDraft(null)
      setInputs({})
    }
  }
  return (
    <div className="mt-3 space-y-3">
      <label className="flex items-center justify-between gap-3 text-sm">
        {t('heavyCommands.enable', 'Queue heavy commands')}
        <Switch
          checked={policy.enabled}
          disabled={disabled || busy}
          onCheckedChange={(enabled) => setDraft({ ...policy, enabled })}
        />
      </label>
      {fields.map((field) => (
        <label key={field.key} className="flex items-center justify-between gap-3 text-xs">
          <span>{field.label}</span>
          <Input
            type="number"
            min={field.min}
            max={field.max}
            step={field.unit === GIB ? 0.25 : 1}
            value={inputs[field.key] ?? policy[field.key] / field.unit}
            disabled={disabled || busy}
            aria-invalid={invalid(field)}
            className="number-input-clean w-24 tabular-nums"
            onChange={(event) => {
              const raw = event.currentTarget.value
              setInputs((current) => ({ ...current, [field.key]: raw }))
              const number = event.currentTarget.valueAsNumber
              if (Number.isFinite(number) && number >= field.min && number <= field.max) {
                setDraft({ ...policy, [field.key]: Math.round(number * field.unit) })
              }
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                void save()
              }
            }}
          />
        </label>
      ))}
      {hasInvalid ? (
        <p className="text-xs text-destructive">
          {t('heavyCommands.invalid', 'Enter values within the allowed ranges.')}
        </p>
      ) : null}
      <Button
        size="sm"
        disabled={!draft || hasInvalid || busy || disabled}
        onClick={() => void save()}
      >
        {busy ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" /> : null}
        {t('heavyCommands.save', 'Save')}
      </Button>
    </div>
  )
}
