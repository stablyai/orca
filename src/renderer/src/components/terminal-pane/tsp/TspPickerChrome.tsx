// A picker's chrome around its list: search field, tabs, scope column, chip strip, level slider and action bar.
import { Search } from 'lucide-react'
import type { TspSpan } from '../../../../../shared/tsp/tsp-prop-readers'
import { Button } from '@/components/ui/button'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { cn } from '@/lib/class-names'
import { TspEditorCaret } from './TspEditorElement'
import { TspRichText } from './TspRichText'
import { keepTerminalFocus } from './tsp-click-action'
import { tspKeyCaps, tspKeyLabel } from './tsp-key-labels'
import { TspNamedIcon } from './tsp-named-icon'
import type { TspPickerActionView, TspPickerChoice, TspPickerLevelView } from './tsp-picker-props'
import { TspPickerMarkView } from './TspPickerRow'
import { TSP_TONE_DOT_CLASS } from './tsp-tone-classes'

export type TspPickerSend = (act: string, value?: string) => void

/** The program's query with its caret; keys stay with the program, so this only draws. */
export function TspPickerSearch({
  query,
  cursor,
  placeholder,
  className
}: {
  query: string
  cursor: number | undefined
  placeholder: string
  className?: string
}): React.JSX.Element {
  const at = Math.max(0, Math.min(query.length, cursor ?? query.length))
  return (
    <div
      role="searchbox"
      aria-label={placeholder}
      className={cn('flex h-10 min-w-0 flex-1 items-center gap-2 text-sm', className)}
    >
      <Search className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate whitespace-pre text-popover-foreground">
        {query.slice(0, at)}
        <TspEditorCaret />
        {query.slice(at)}
        {query.length === 0 ? <span className="text-muted-foreground">{placeholder}</span> : null}
      </span>
    </div>
  )
}

export function TspPickerKeys({ keys }: { keys: readonly string[] }): React.JSX.Element | null {
  return keys.length > 0 ? (
    <ShortcutKeyCombo
      size="compact"
      keys={tspKeyCaps(keys).map((key) => tspKeyLabel(key))}
      className="ml-1"
    />
  ) : null
}

export function TspPickerHeadActions({
  actions,
  send
}: {
  actions: readonly TspPickerActionView[]
  send: TspPickerSend
}): React.JSX.Element {
  return (
    <>
      {actions.map((action) => (
        <Button
          key={action.id}
          variant={action.on ? 'secondary' : 'ghost'}
          size="icon-sm"
          aria-label={action.label}
          aria-pressed={action.on}
          title={[action.label, action.keys.map((key) => tspKeyLabel(key)).join('+')]
            .filter(Boolean)
            .join('  ')}
          disabled={action.disabled !== undefined}
          onMouseDown={keepTerminalFocus}
          onClick={() => send(action.id)}
        >
          {action.icon ? (
            <TspNamedIcon name={action.icon} className="size-4" />
          ) : (
            action.label.slice(0, 1)
          )}
        </Button>
      ))}
    </>
  )
}

export function TspPickerTabs({
  tabs,
  active,
  act,
  send
}: {
  tabs: readonly TspPickerChoice[]
  active: string | undefined
  act: 'tab' | 'strip'
  send: TspPickerSend
}): React.JSX.Element {
  return (
    <div role="tablist" className="flex flex-wrap items-center gap-1">
      {tabs.map((tab) => {
        const on = tab.id === active || tab.on === true
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={on}
            disabled={tab.disabled !== undefined}
            title={tab.disabled || undefined}
            className={cn(
              'flex h-6 items-center gap-1.5 rounded-md px-2 text-xs transition-colors disabled:opacity-50',
              on
                ? 'bg-secondary font-medium text-secondary-foreground'
                : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground'
            )}
            onMouseDown={keepTerminalFocus}
            onClick={() => send(act, tab.id)}
          >
            {tab.dot ? (
              <span className={cn('size-1.5 rounded-full', TSP_TONE_DOT_CLASS[tab.dot])} />
            ) : null}
            <TspRichText spans={tab.label} className="whitespace-pre" />
            {tab.count !== undefined ? (
              <span className="tabular-nums opacity-60">{tab.count}</span>
            ) : null}
          </button>
        )
      })}
    </div>
  )
}

export function TspPickerScopes({
  scopes,
  active,
  rail,
  send
}: {
  scopes: readonly TspPickerChoice[]
  active: string | undefined
  rail: boolean
  send: TspPickerSend
}): React.JSX.Element {
  return (
    <div
      className={cn(
        'scrollbar-sleek flex shrink-0 flex-col gap-0.5 overflow-x-hidden overflow-y-auto border-r border-border p-1.5',
        rail ? 'w-11 items-center' : 'w-44'
      )}
    >
      {scopes.map((scope, index) => {
        const on = scope.id === active
        const label = scope.label.map((span: TspSpan) => span.t).join('')
        const groupHead = !rail && scope.group && scope.group !== scopes[index - 1]?.group
        return (
          <div key={scope.id} className="contents">
            {groupHead ? (
              <div className="px-2 pt-2 pb-1 text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
                {scope.group}
              </div>
            ) : null}
            <button
              type="button"
              aria-pressed={on}
              aria-label={rail ? label : undefined}
              title={
                rail
                  ? `${label}${scope.count !== undefined ? ` · ${scope.count}` : ''}`
                  : scope.disabled || undefined
              }
              disabled={scope.disabled !== undefined}
              className={cn(
                'relative flex shrink-0 items-center gap-2 rounded-md text-xs transition-colors disabled:opacity-50',
                rail ? 'size-8 justify-center' : 'h-7 px-2',
                on
                  ? 'bg-accent font-medium text-accent-foreground'
                  : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'
              )}
              onMouseDown={keepTerminalFocus}
              onClick={() => send('scope', scope.id)}
            >
              <TspPickerMarkView mark={scope.mark} icon={scope.icon} />
              {rail ? null : (
                <TspRichText spans={scope.label} className="flex-1 truncate text-left" />
              )}
              {!rail && scope.count !== undefined ? (
                <span className="tabular-nums opacity-60">{scope.count}</span>
              ) : null}
              {scope.dot ? (
                <span
                  className={cn(
                    'size-1.5 rounded-full',
                    rail && 'absolute right-1 bottom-1',
                    TSP_TONE_DOT_CLASS[scope.dot]
                  )}
                />
              ) : null}
            </button>
          </div>
        )
      })}
    </div>
  )
}

export function TspPickerLevel({
  level,
  send
}: {
  level: TspPickerLevelView
  send: TspPickerSend
}): React.JSX.Element {
  const valueIndex = level.steps.findIndex((step) => step.id === level.value)
  return (
    <div className="flex items-center gap-3 text-xs text-muted-foreground">
      <span
        className="flex shrink-0 items-center gap-1.5"
        title={level.icon ? level.label : undefined}
      >
        {level.icon ? <TspNamedIcon name={level.icon} className="size-3.5" /> : level.label}
      </span>
      <div role="radiogroup" aria-label={level.label} className="flex flex-1 items-center gap-0.5">
        {level.steps.map((step, index) => (
          <button
            key={step.id}
            type="button"
            role="radio"
            aria-checked={step.id === level.value}
            disabled={level.disabled !== undefined}
            title={level.disabled || undefined}
            className={cn(
              'flex h-6 flex-1 items-center justify-center rounded-sm border-b-2 text-2xs transition-colors disabled:opacity-50',
              index <= valueIndex ? 'border-foreground/70' : 'border-border',
              step.id === level.value
                ? 'font-semibold text-foreground'
                : 'hover:bg-accent hover:text-accent-foreground'
            )}
            onMouseDown={keepTerminalFocus}
            onClick={() => send('level', step.id)}
          >
            {step.label}
          </button>
        ))}
      </div>
      {level.detail ? (
        <span className="max-w-48 shrink-0 truncate font-mono text-2xs opacity-70">
          {level.detail}
        </span>
      ) : null}
    </div>
  )
}

export function TspPickerActionBar({
  actions,
  send
}: {
  actions: readonly TspPickerActionView[]
  send: TspPickerSend
}): React.JSX.Element {
  const button = (action: TspPickerActionView): React.JSX.Element => (
    <Button
      key={action.id}
      size="xs"
      variant={
        action.primary
          ? 'default'
          : action.danger
            ? 'destructive'
            : action.on
              ? 'secondary'
              : 'ghost'
      }
      aria-pressed={action.on || undefined}
      disabled={action.disabled !== undefined}
      title={action.disabled || undefined}
      onMouseDown={keepTerminalFocus}
      onClick={() => send(action.id)}
    >
      {action.icon ? <TspNamedIcon name={action.icon} className="size-3.5" /> : null}
      {action.label}
      <TspPickerKeys keys={action.keys} />
    </Button>
  )
  return (
    <div className="flex items-center gap-1">
      {actions.filter((action) => !action.end).map(button)}
      <span className="flex-1" />
      {actions.filter((action) => action.end).map(button)}
    </div>
  )
}
