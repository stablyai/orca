// @protected-copy: preserve copy used by security settings.
import { useId, useState } from 'react'
import type React from 'react'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { Switch } from '../../ui/switch'
import { SettingsDisabledControlTooltip } from './SettingsDisabledControlTooltip'
import { useSaveNumberBeforeWindowClose } from './use-save-number-before-window-close'
import { normalizeColor } from '@/lib/terminal/appearance/terminal-theme'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { SettingScopeLabel } from '../host-scope/setting-scope-label'
import type { GlobalSettings } from '#shared/settings/global-settings-types'

export { SettingsSegmentedControl } from './SettingsSegmentedControl'

type SettingsRowProps = {
  label: React.ReactNode
  description?: React.ReactNode
  control: React.ReactNode
  className?: string
  labelId?: string
  descriptionId?: string
  htmlFor?: string
  labelAccessory?: React.ReactNode
  note?: React.ReactNode
  alignTop?: boolean
  id?: string
  /** The setting the row edits; its declared scope labels the row while Settings shows another host. */
  setting?: keyof GlobalSettings
}

export function SettingsRow({
  label,
  description,
  control,
  className,
  labelId,
  descriptionId,
  htmlFor,
  labelAccessory,
  note,
  alignTop,
  id,
  setting
}: SettingsRowProps): React.JSX.Element {
  const labelElement = (
    <Label id={labelId} htmlFor={htmlFor} className={cn('select-text', htmlFor && 'w-fit')}>
      {label}
    </Label>
  )
  return (
    <div
      id={id}
      data-settings-row=""
      className={cn(
        // A narrow host (a bot's right panel) puts the control under the label.
        'flex flex-wrap gap-x-4 gap-y-2',
        description ? 'py-3' : 'py-2',
        alignTop ? 'items-start' : 'items-center justify-between',
        className
      )}
    >
      {/* The 8rem basis is where the control wraps under the label. A caller that turns the row
          into a column makes that basis a height, so cap the label at the height of its text. */}
      <div
        className={cn('min-w-0 grow basis-32 max-h-max', description ? 'space-y-1' : 'space-y-0.5')}
      >
        {labelAccessory || setting ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {labelElement}
            {labelAccessory}
            <SettingScopeLabel setting={setting} />
          </div>
        ) : (
          labelElement
        )}
        {description ? (
          <p id={descriptionId} className="select-text text-xs text-muted-foreground">
            {description}
          </p>
        ) : null}
        {note}
      </div>
      <div className="max-w-full shrink-0">{control}</div>
    </div>
  )
}

type SettingsSwitchRowProps = {
  id?: string
  label: React.ReactNode
  description?: React.ReactNode
  /** Id of a description that is not shown under the label. */
  describedBy?: string
  labelAccessory?: React.ReactNode
  note?: React.ReactNode
  checked: boolean
  onChange: (checked: boolean) => void
  className?: string
  ariaLabel?: string
  disabled?: boolean
  setting?: keyof GlobalSettings
}

export function SettingsSwitchRow({
  id,
  label,
  description,
  describedBy,
  labelAccessory,
  note,
  checked,
  onChange,
  className,
  ariaLabel,
  disabled,
  setting
}: SettingsSwitchRowProps): React.JSX.Element {
  const switchId = useId()
  const descriptionId = description ? `${switchId}-description` : undefined
  return (
    <SettingsRow
      id={id}
      label={label}
      // Rich labels can contain their own focusable controls, such as the history size badge.
      htmlFor={typeof label === 'string' || !ariaLabel ? switchId : undefined}
      description={description}
      descriptionId={descriptionId}
      labelAccessory={labelAccessory}
      note={note}
      className={className}
      setting={setting}
      control={
        <Switch
          id={switchId}
          aria-describedby={descriptionId ?? describedBy}
          checked={checked}
          onCheckedChange={onChange}
          disabled={disabled}
          aria-label={ariaLabel ?? (typeof label === 'string' ? label : undefined)}
        />
      }
    />
  )
}

type SettingsBadgeProps = {
  tone?: 'neutral' | 'accent' | 'muted'
  children: React.ReactNode
  className?: string
}

export function SettingsBadge({
  tone = 'neutral',
  children,
  className
}: SettingsBadgeProps): React.JSX.Element {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-3xs font-medium',
        tone === 'accent'
          ? 'border-foreground/20 bg-foreground/10 text-foreground'
          : tone === 'muted'
            ? 'border-border/40 bg-muted/30 text-muted-foreground'
            : 'border-border/50 bg-background/50 text-foreground/80',
        className
      )}
    >
      {children}
    </span>
  )
}

type SettingsSubsectionHeaderProps = {
  title: React.ReactNode
  description?: React.ReactNode
  action?: React.ReactNode
  className?: string
}

export function SettingsSubsectionHeader({
  title,
  description,
  action,
  className
}: SettingsSubsectionHeaderProps): React.JSX.Element {
  return (
    <div className={cn('flex flex-wrap items-start justify-between gap-x-3 gap-y-2', className)}>
      <div className="min-w-0 grow basis-52 space-y-1 wrap-anywhere">
        <h3 data-settings-group-heading="" className="text-sm font-semibold">
          {title}
        </h3>
        {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
      </div>
      {action ? <div className="max-w-full shrink-0">{action}</div> : null}
    </div>
  )
}

type ColorFieldProps = {
  label: string
  description: string
  value: string
  fallback: string
  onChange: (value: string) => void
}

type NumberFieldProps = {
  label: string
  description?: string
  /** undefined renders the field empty — pair it with `placeholder` and `onClear` for an unset state. */
  value: number | undefined
  defaultValue?: number
  min: number
  max?: number
  step?: number
  integer?: boolean
  onChange: (value: number) => void | Promise<void>
  /** False when a change can need the user's confirmation, which a closing window can't ask for. */
  saveOnWindowClose?: boolean
  /** When set, emptying the field clears the setting instead of snapping back to the current value. */
  onClear?: () => void
  /** With `onClear`, a typed 0 clears the setting like an empty field (0 means "automatic"). */
  clearOnZero?: boolean
  placeholder?: string
  suffix?: string
  className?: string
  disabled?: boolean
  disabledReason?: string
}

export function ColorField({
  label,
  description,
  value,
  fallback,
  onChange
}: ColorFieldProps): React.JSX.Element {
  const fieldId = useId()
  const normalized = normalizeColor(value, fallback)

  return (
    <SettingsRow
      label={label}
      htmlFor={fieldId}
      description={description}
      control={
        <div className="flex items-center gap-2">
          <input
            aria-label={label}
            type="color"
            value={normalized}
            onChange={(e) => onChange(e.target.value)}
            className="h-8 w-10 rounded-md border border-input bg-transparent p-1 focus-visible:outline-hidden forced-colors:focus-visible:outline-[Highlight] focus-visible:ring-[3px] focus-visible:ring-ring/50"
          />
          <Input
            id={fieldId}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder={fallback}
            className="w-32 text-xs"
          />
        </div>
      }
    />
  )
}

export function NumberField({
  label,
  description,
  value,
  defaultValue,
  min,
  max,
  step = 1,
  integer = false,
  onChange,
  saveOnWindowClose = true,
  onClear,
  clearOnZero = false,
  placeholder,
  suffix,
  className,
  disabled = false,
  disabledReason
}: NumberFieldProps): React.JSX.Element {
  const t = useTranslate()
  const savedDraft = Number.isFinite(value) ? String(value) : ''
  const [draft, setDraft] = useState(savedDraft)
  const [prevValue, setPrevValue] = useState(value)

  if (value !== prevValue) {
    setPrevValue(value)
    setDraft(savedDraft)
  }

  const commit = (): void | Promise<void> => {
    if (disabled) {
      return
    }
    const revert = (): void => setDraft(savedDraft)
    const trimmed = draft.trim()
    const next = Number(trimmed)
    if (trimmed === '' || (clearOnZero && next === 0)) {
      if (!onClear) {
        // Empty input resets rather than committing zero.
        revert()
        return
      }
      setDraft('')
      // Re-blurring an already-empty field must not write the setting again.
      if (value !== undefined) {
        onClear()
      }
      return
    }
    if (Number.isFinite(next) && (!integer || Number.isSafeInteger(next))) {
      const clamped = max === undefined ? Math.max(min, next) : Math.min(max, Math.max(min, next))
      setDraft(String(clamped))
      if (clamped !== value) {
        return onChange(clamped)
      }
    } else {
      revert()
    }
  }

  useSaveNumberBeforeWindowClose({
    draft,
    value,
    min,
    max,
    commit: () => (saveOnWindowClose ? commit() : undefined)
  })

  return (
    <SettingsRow
      className={className}
      label={label}
      description={
        description || defaultValue !== undefined ? (
          <>
            {description}
            {defaultValue !== undefined ? (
              <span className="ml-1 text-muted-foreground/70">
                {t('auto.components.settings.SettingsFormControls.b661b034ec', '· Default:')}{' '}
                {defaultValue}
              </span>
            ) : null}
          </>
        ) : undefined
      }
      control={
        <div className="flex items-center gap-2">
          <SettingsDisabledControlTooltip reason={disabled ? disabledReason : undefined}>
            <Input
              type="number"
              disabled={disabled}
              min={min}
              max={max}
              step={step}
              aria-label={label}
              placeholder={placeholder}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={() => void commit()}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  void commit()
                }
                if (e.key === 'Escape' && draft !== savedDraft) {
                  // Settings closes on an Escape nothing has handled.
                  e.preventDefault()
                  setDraft(savedDraft)
                }
              }}
              className="number-input-clean w-24 tabular-nums"
            />
          </SettingsDisabledControlTooltip>
          {suffix ? <span className="shrink-0 text-xs text-muted-foreground">{suffix}</span> : null}
        </div>
      }
    />
  )
}
