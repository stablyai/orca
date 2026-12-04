// Cards' interactive components. Inputs write their binding locally (no model call); only a
// Button press reaches the agent, as the person's own visible message.

import { useId, useState } from 'react'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Slider } from '@/components/ui/slider'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import { isOrcaUiObject } from '../../../../../../shared/native-chat/cards/orca-ui-data-model'
import {
  orcaUiBindingPath,
  orcaUiFailedChecks,
  resolveOrcaUiBoolean,
  resolveOrcaUiNumber,
  resolveOrcaUiString,
  resolveOrcaUiStringList,
  type OrcaUiScope
} from '../../../../../../shared/native-chat/cards/orca-ui-resolve'
import type { OrcaUiComponent } from '../../../../../../shared/native-chat/cards/orca-ui-catalog'
import {
  useNativeChatCardRender,
  type NativeChatCardNodeProps
} from './native-chat-card-render-context'
import { nativeChatCardLabel } from './native-chat-card-label'

/** Where an input writes, and a setter; read-only when its value isn't a binding. */
function useBinding(component: OrcaUiComponent, scope: OrcaUiScope) {
  const render = useNativeChatCardRender()
  const path = orcaUiBindingPath(component.value, scope)
  return {
    path,
    set: (value: string | number | boolean | string[]) => {
      if (path) {
        render.write(path, value)
      }
    }
  }
}

function FieldErrors({ id, errors }: { id: string; errors: string[] }): React.JSX.Element | null {
  return errors.length > 0 ? (
    <div id={id} className="text-xs text-destructive">
      {errors.join(' · ')}
    </div>
  ) : null
}

/** Checks show once the person has touched the field, so a fresh form isn't all red. */
function useTouched(): [boolean, () => void] {
  const [touched, setTouched] = useState(false)
  return [touched, () => setTouched(true)]
}

const BUTTON_VARIANT = { primary: 'default', borderless: 'ghost', default: 'outline' } as const

export function NativeChatCardButton({
  component,
  scope
}: NativeChatCardNodeProps): React.JSX.Element {
  const render = useNativeChatCardRender()
  const failed = orcaUiFailedChecks(component, scope)
  const label = nativeChatCardLabel(render.components, component, scope)
  const childId = typeof component.child === 'string' ? component.child : null
  const child = childId ? render.components.get(childId) : undefined
  const text = child?.component === 'Text' ? resolveOrcaUiString(child.text, scope) : label
  const variant =
    BUTTON_VARIANT[
      (typeof component.variant === 'string'
        ? component.variant
        : 'default') as keyof typeof BUTTON_VARIANT
    ] ?? 'outline'
  return (
    <Button
      type="button"
      size="sm"
      variant={variant}
      disabled={!render.act || render.sending || failed.length > 0}
      title={failed[0]}
      aria-label={label && label !== text ? label : undefined}
      onClick={(event) => render.act?.(component, scope, text || label, event)}
      className="max-w-full self-start whitespace-normal [overflow-wrap:anywhere]"
    >
      {text || label}
    </Button>
  )
}

export function NativeChatCardTextField({
  component,
  scope
}: NativeChatCardNodeProps): React.JSX.Element {
  const id = useId()
  const { path, set } = useBinding(component, scope)
  const [touched, touch] = useTouched()
  const errors = touched ? orcaUiFailedChecks(component, scope) : []
  const value = resolveOrcaUiString(component.value, scope)
  const placeholder =
    component.placeholder === undefined
      ? undefined
      : resolveOrcaUiString(component.placeholder, scope)
  const common = {
    id,
    value,
    placeholder,
    readOnly: path === null,
    'aria-invalid': errors.length > 0 || undefined,
    'aria-describedby': errors.length > 0 ? `${id}-errors` : undefined,
    onBlur: touch
  }
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Label htmlFor={id} className="text-xs text-muted-foreground">
        {nativeChatCardLabel(new Map(), component, scope)}
      </Label>
      {component.variant === 'longText' ? (
        <Textarea {...common} rows={3} onChange={(event) => set(event.target.value)} />
      ) : (
        <Input
          {...common}
          type={
            component.variant === 'number'
              ? 'number'
              : component.variant === 'obscured'
                ? 'password'
                : 'text'
          }
          onChange={(event) =>
            set(
              component.variant === 'number' &&
                event.target.value !== '' &&
                Number.isFinite(Number(event.target.value))
                ? Number(event.target.value)
                : event.target.value
            )
          }
        />
      )}
      <FieldErrors id={`${id}-errors`} errors={errors} />
    </div>
  )
}

export function NativeChatCardCheckBox({
  component,
  scope
}: NativeChatCardNodeProps): React.JSX.Element {
  const id = useId()
  const { path, set } = useBinding(component, scope)
  return (
    <div className="flex items-center gap-2">
      <Checkbox
        id={id}
        checked={resolveOrcaUiBoolean(component.value, scope)}
        disabled={path === null}
        onCheckedChange={(checked) => set(checked === true)}
      />
      <Label htmlFor={id} className="text-sm font-normal">
        {nativeChatCardLabel(new Map(), component, scope)}
      </Label>
    </div>
  )
}

function ChoiceOptions(
  component: OrcaUiComponent,
  scope: OrcaUiScope
): { label: string; value: string }[] {
  return (Array.isArray(component.options) ? component.options : []).flatMap((option) =>
    isOrcaUiObject(option) && typeof option.value === 'string'
      ? [{ value: option.value, label: resolveOrcaUiString(option.label, scope) }]
      : []
  )
}

export function NativeChatCardChoicePicker({
  component,
  scope
}: NativeChatCardNodeProps): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const { set } = useBinding(component, scope)
  const [filter, setFilter] = useState('')
  const selected = resolveOrcaUiStringList(component.value, scope)
  const picked = new Set(selected)
  const multiple = component.variant === 'multipleSelection'
  const all = ChoiceOptions(component, scope)
  const options =
    component.filterable === true && filter
      ? all.filter((option) => option.label.toLowerCase().includes(filter.toLowerCase()))
      : all
  const label = component.label === undefined ? '' : resolveOrcaUiString(component.label, scope)
  const toggle = (value: string): void =>
    set(
      multiple
        ? picked.has(value)
          ? selected.filter((v) => v !== value)
          : [...selected, value]
        : [value]
    )
  return (
    <div
      role="group"
      aria-labelledby={label ? id : undefined}
      className="flex min-w-0 flex-col gap-1.5"
    >
      {label ? (
        <div id={id} className="text-xs text-muted-foreground">
          {label}
        </div>
      ) : null}
      {component.filterable === true ? (
        <Input
          value={filter}
          placeholder={t('components.native-chat.cards.filterOptions', 'Filter')}
          aria-label={t('components.native-chat.cards.filterOptions', 'Filter')}
          onChange={(event) => setFilter(event.target.value)}
          className="h-8"
        />
      ) : null}
      {component.displayStyle === 'chips' ? (
        <div className="flex flex-wrap gap-1.5">
          {options.map((option) => {
            const on = picked.has(option.value)
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={on}
                onClick={() => toggle(option.value)}
                className={cn(
                  'inline-flex h-7 items-center rounded-full border px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  on
                    ? 'border-foreground/60 bg-accent text-accent-foreground'
                    : 'border-border hover:bg-accent'
                )}
              >
                {option.label}
              </button>
            )
          })}
        </div>
      ) : multiple ? (
        options.map((option) => (
          <div key={option.value} className="flex items-center gap-2">
            <Checkbox
              id={`${id}-${option.value}`}
              checked={picked.has(option.value)}
              onCheckedChange={() => toggle(option.value)}
            />
            <Label htmlFor={`${id}-${option.value}`} className="text-sm font-normal">
              {option.label}
            </Label>
          </div>
        ))
      ) : (
        <RadioGroup value={selected[0] ?? ''} onValueChange={(value) => set([value])}>
          {options.map((option) => (
            <div key={option.value} className="flex items-center gap-2">
              <RadioGroupItem id={`${id}-${option.value}`} value={option.value} />
              <Label htmlFor={`${id}-${option.value}`} className="text-sm font-normal">
                {option.label}
              </Label>
            </div>
          ))}
        </RadioGroup>
      )}
    </div>
  )
}

export function NativeChatCardSlider({
  component,
  scope
}: NativeChatCardNodeProps): React.JSX.Element {
  const id = useId()
  const { path, set } = useBinding(component, scope)
  const min = typeof component.min === 'number' ? component.min : 0
  const max = typeof component.max === 'number' && component.max > min ? component.max : min + 1
  const steps = typeof component.steps === 'number' && component.steps >= 1 ? component.steps : null
  const value = Math.min(max, Math.max(min, resolveOrcaUiNumber(component.value, scope) ?? min))
  const label = component.label === undefined ? '' : resolveOrcaUiString(component.label, scope)
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2 text-xs text-muted-foreground">
        <span id={id}>{label}</span>
        <span className="tabular-nums text-foreground">{value}</span>
      </div>
      <Slider
        min={min}
        max={max}
        step={steps ? (max - min) / steps : max - min <= 100 ? 1 : (max - min) / 100}
        value={[value]}
        disabled={path === null}
        thumbLabels={[label || nativeChatCardLabel(new Map(), component, scope)]}
        onValueChange={([next]) => set(next)}
      />
    </div>
  )
}

export function NativeChatCardDateTime({
  component,
  scope
}: NativeChatCardNodeProps): React.JSX.Element {
  const id = useId()
  const { path, set } = useBinding(component, scope)
  const date = component.enableDate === true
  const time = component.enableTime === true
  const type = date && time ? 'datetime-local' : time ? 'time' : 'date'
  const raw = resolveOrcaUiString(component.value, scope)
  // ISO values carry seconds or a zone the native inputs don't take; show what they can.
  const value =
    type === 'datetime-local'
      ? raw.slice(0, 16)
      : type === 'date'
        ? raw.slice(0, 10)
        : raw.slice(0, 5)
  const bound = (field: unknown): string | undefined => {
    const text = field === undefined ? '' : resolveOrcaUiString(field, scope)
    return text
      ? type === 'datetime-local'
        ? text.slice(0, 16)
        : type === 'date'
          ? text.slice(0, 10)
          : text.slice(0, 5)
      : undefined
  }
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Label htmlFor={id} className="text-xs text-muted-foreground">
        {nativeChatCardLabel(new Map(), component, scope)}
      </Label>
      <Input
        id={id}
        type={type}
        value={value}
        min={bound(component.min)}
        max={bound(component.max)}
        readOnly={path === null}
        onChange={(event) => set(event.target.value)}
        className="w-fit"
      />
    </div>
  )
}
