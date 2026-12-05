// Cards' interactive components. Inputs write their binding locally (no model call); only a
// Button press reaches the agent, as the person's own visible message.

import { useId, useState } from 'react'
import { Check } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Slider } from '@/components/ui/slider'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import {
  orcaUiChoice,
  orcaUiLabel,
  orcaUiSlider,
  orcaUiTypedValue
} from '../../../../../../shared/native-chat/cards/orca-ui-component-view'
import {
  orcaUiBindingPath,
  orcaUiFailedChecks,
  resolveOrcaUiBoolean,
  resolveOrcaUiString,
  type OrcaUiScope
} from '../../../../../../shared/native-chat/cards/orca-ui-resolve'
import type { OrcaUiComponent } from '../../../../../../shared/native-chat/cards/orca-ui-catalog'
import {
  orcaUiChoiceKey,
  orcaUiSendsAction
} from '../../../../../../shared/native-chat/cards/orca-ui-action-message'
import { useNativeChatCardRender, type NativeChatCardNodeProps } from './native-chat-cards-context'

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

const BUTTON_VARIANT: Record<string, 'default' | 'ghost' | 'outline'> = {
  primary: 'default',
  borderless: 'ghost'
}

function NativeChatCardButton({ component, scope }: NativeChatCardNodeProps): React.JSX.Element {
  const render = useNativeChatCardRender()
  const failed = orcaUiFailedChecks(component, scope)
  const label = orcaUiLabel(component, scope, render.components)
  const child = typeof component.child === 'string' ? render.components.get(component.child) : null
  const text = (child?.component === 'Text' ? resolveOrcaUiString(child.text, scope) : '') || label
  // Once one action is clicked the card's actions are spent: the clicked one stays marked.
  const sends = orcaUiSendsAction(component)
  const chosen = sends && render.chosen === orcaUiChoiceKey(component, scope)
  const spent = sends && render.chosen !== null
  return (
    <Button
      type="button"
      size="sm"
      // The pick is filled and the rest outlined, whatever the agent styled them as.
      variant={
        chosen
          ? 'default'
          : spent
            ? 'outline'
            : (BUTTON_VARIANT[String(component.variant)] ?? 'outline')
      }
      // The pick stays drawn at full strength; the card refuses a second send either way.
      disabled={!render.act || render.sending || failed.length > 0 || (spent && !chosen)}
      title={failed[0]}
      aria-label={label && label !== text ? label : undefined}
      aria-pressed={sends && render.chosen !== null ? chosen : undefined}
      onClick={spent ? undefined : (event) => render.act?.(component, scope, text, event)}
      className="max-w-full self-start whitespace-normal [overflow-wrap:anywhere]"
    >
      {chosen ? <Check aria-hidden className="size-3.5" /> : null}
      {text}
    </Button>
  )
}

function NativeChatCardTextField({ component, scope }: NativeChatCardNodeProps): React.JSX.Element {
  const id = useId()
  const { path, set } = useBinding(component, scope)
  // Checks show once the person has touched the field, so a fresh form isn't all red.
  const [touched, setTouched] = useState(false)
  const errors = touched ? orcaUiFailedChecks(component, scope) : []
  const common = {
    id,
    value: resolveOrcaUiString(component.value, scope),
    placeholder: resolveOrcaUiString(component.placeholder, scope) || undefined,
    readOnly: path === null,
    'aria-invalid': errors.length > 0 || undefined,
    'aria-describedby': errors.length > 0 ? `${id}-errors` : undefined,
    onBlur: () => setTouched(true),
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      set(orcaUiTypedValue(component, event.target.value))
  }
  const types: Record<string, string> = { number: 'number', obscured: 'password' }
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Label htmlFor={id} variant="settings">
        {orcaUiLabel(component, scope)}
      </Label>
      {component.variant === 'longText' ? (
        <Textarea {...common} rows={3} />
      ) : (
        <Input {...common} type={types[String(component.variant)] ?? 'text'} />
      )}
      {errors.length > 0 ? (
        <div id={`${id}-errors`} className="text-xs text-destructive">
          {errors.join(' · ')}
        </div>
      ) : null}
    </div>
  )
}

function CheckRow({
  id,
  label,
  children
}: {
  id: string
  label: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flex items-center gap-2">
      {children}
      <Label htmlFor={id} variant="dialog">
        {label}
      </Label>
    </div>
  )
}

function NativeChatCardCheckBox({ component, scope }: NativeChatCardNodeProps): React.JSX.Element {
  const id = useId()
  const { path, set } = useBinding(component, scope)
  return (
    <CheckRow id={id} label={orcaUiLabel(component, scope)}>
      <Checkbox
        id={id}
        checked={resolveOrcaUiBoolean(component.value, scope)}
        disabled={path === null}
        onCheckedChange={(checked) => set(checked === true)}
      />
    </CheckRow>
  )
}

function NativeChatCardChoicePicker({
  component,
  scope
}: NativeChatCardNodeProps): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const { set } = useBinding(component, scope)
  const [filter, setFilter] = useState('')
  const choice = orcaUiChoice(component, scope, filter)
  const filterLabel = t('components.native-chat.cards.filterOptions', 'Filter')
  return (
    <div
      role="group"
      aria-labelledby={choice.label ? id : undefined}
      className="flex min-w-0 flex-col gap-1.5"
    >
      {choice.label ? (
        <div id={id} className="text-xs text-muted-foreground">
          {choice.label}
        </div>
      ) : null}
      {component.filterable === true ? (
        <Input
          value={filter}
          placeholder={filterLabel}
          aria-label={filterLabel}
          onChange={(event) => setFilter(event.target.value)}
          className="h-8"
        />
      ) : null}
      {component.displayStyle === 'chips' ? (
        <div className="flex flex-wrap gap-1.5">
          {choice.options.map((option) => {
            const on = choice.picked.has(option.value)
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={on}
                onClick={() => set(choice.toggle(option.value))}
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
      ) : choice.multiple ? (
        choice.options.map((option) => (
          <CheckRow key={option.value} id={`${id}-${option.value}`} label={option.label}>
            <Checkbox
              id={`${id}-${option.value}`}
              checked={choice.picked.has(option.value)}
              onCheckedChange={() => set(choice.toggle(option.value))}
            />
          </CheckRow>
        ))
      ) : (
        <RadioGroup value={choice.selected[0] ?? ''} onValueChange={(value) => set([value])}>
          {choice.options.map((option) => (
            <CheckRow key={option.value} id={`${id}-${option.value}`} label={option.label}>
              <RadioGroupItem id={`${id}-${option.value}`} value={option.value} />
            </CheckRow>
          ))}
        </RadioGroup>
      )}
    </div>
  )
}

function NativeChatCardSlider({ component, scope }: NativeChatCardNodeProps): React.JSX.Element {
  const id = useId()
  const { path, set } = useBinding(component, scope)
  const slider = orcaUiSlider(component, scope)
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2 text-xs text-muted-foreground">
        <span id={id}>{slider.label}</span>
        <span className="tabular-nums text-foreground">{slider.value}</span>
      </div>
      <Slider
        min={slider.min}
        max={slider.max}
        step={slider.step}
        value={[slider.value]}
        disabled={path === null}
        thumbLabels={[orcaUiLabel(component, scope)]}
        onValueChange={([next]) => set(next)}
      />
    </div>
  )
}

// ISO values carry seconds or a zone the native inputs don't take; show what they can.
const DATE_TIME_LENGTH = { 'datetime-local': 16, date: 10, time: 5 }

function NativeChatCardDateTime({ component, scope }: NativeChatCardNodeProps): React.JSX.Element {
  const id = useId()
  const { path, set } = useBinding(component, scope)
  const date = component.enableDate === true
  const time = component.enableTime === true
  const type = date && time ? 'datetime-local' : time ? 'time' : 'date'
  const shown = (field: unknown): string =>
    resolveOrcaUiString(field, scope).slice(0, DATE_TIME_LENGTH[type])
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Label htmlFor={id} variant="settings">
        {orcaUiLabel(component, scope)}
      </Label>
      <Input
        id={id}
        type={type}
        value={shown(component.value)}
        min={shown(component.min) || undefined}
        max={shown(component.max) || undefined}
        readOnly={path === null}
        onChange={(event) => set(event.target.value)}
        className="w-fit"
      />
    </div>
  )
}

export const NATIVE_CHAT_CARD_CONTROLS = {
  Button: NativeChatCardButton,
  TextField: NativeChatCardTextField,
  CheckBox: NativeChatCardCheckBox,
  ChoicePicker: NativeChatCardChoicePicker,
  Slider: NativeChatCardSlider,
  DateTimeInput: NativeChatCardDateTime
}
