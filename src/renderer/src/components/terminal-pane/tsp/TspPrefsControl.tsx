// One settings row's typed control; every change is a `change` event the program applies and echoes back.
import { Check, ChevronDown, Minus, Plus } from 'lucide-react'
import type { TspInteractionEvent } from '../../../../../shared/tsp/tsp-document-contract'
import { Button } from '@/components/ui/button'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/class-names'
import { TspEditorCaret } from './TspEditorElement'
import { keepTerminalFocus } from './tsp-click-action'
import { tspKeyCaps, tspKeyLabel } from './tsp-key-labels'
import type { TspPrefsEditing, TspPrefsRow } from './tsp-prefs-props'
import { useTranslate } from '@/i18n/use-translate'

// Up to this many short options draw as a segmented control; more open a menu.
const SEGMENTED_MAX = 4

type Send = (event: TspInteractionEvent) => void

function DraftText({ draft, cursor }: { draft: string; cursor?: number }): React.JSX.Element {
  const at = Math.max(0, Math.min(draft.length, cursor ?? draft.length))
  return (
    <span className="whitespace-pre">
      {draft.slice(0, at)}
      <TspEditorCaret />
      {draft.slice(at)}
    </span>
  )
}

const FIELD_CLASS =
  'flex h-7 min-w-0 items-center gap-1.5 rounded-md border border-input bg-transparent px-2 text-xs text-foreground shadow-xs transition-colors hover:bg-accent/50'

export function TspPrefsControl({
  nodeId,
  row,
  editing,
  send
}: {
  nodeId: string
  row: TspPrefsRow
  editing: TspPrefsEditing | undefined
  send: Send
}): React.JSX.Element {
  const t = useTranslate()
  const { control } = row
  const disabled = row.disabled !== undefined
  const change = (value: boolean | number | string | readonly string[]): void =>
    send({ ev: 'change', id: nodeId, item: row.id, value })
  const edit = (): void =>
    send(
      editing?.row === row.id
        ? { ev: 'action', id: nodeId, act: 'close', value: row.id }
        : { ev: 'action', id: nodeId, act: 'edit', value: row.id }
    )
  const open = editing?.row === row.id

  switch (control.k) {
    case 'switch':
      return (
        <Switch
          checked={control.on}
          disabled={disabled}
          aria-label={row.label}
          onMouseDown={keepTerminalFocus}
          onCheckedChange={(on) => change(on)}
        />
      )
    case 'choice': {
      const segmented =
        control.style === 'segmented' ||
        (control.style === 'auto' &&
          control.options.length <= SEGMENTED_MAX &&
          control.options.every((option) => option.label.length <= 12))
      if (segmented) {
        return (
          <div role="radiogroup" aria-label={row.label} className="flex rounded-md bg-muted p-0.5">
            {control.options.map((option) => (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={option.value === control.value}
                title={option.detail}
                disabled={disabled}
                className={cn(
                  'h-6 rounded-sm px-2.5 text-xs transition-colors disabled:opacity-50',
                  option.value === control.value
                    ? 'bg-background font-medium text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                )}
                onMouseDown={keepTerminalFocus}
                onClick={() => change(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
        )
      }
      const current = control.options.find((option) => option.value === control.value)
      return (
        <div className="relative">
          <button
            type="button"
            aria-haspopup="listbox"
            aria-expanded={open}
            disabled={disabled}
            className={cn(FIELD_CLASS, 'max-w-56', control.mono && 'font-mono')}
            onMouseDown={keepTerminalFocus}
            onClick={edit}
          >
            <span className="truncate">{current?.label ?? control.value}</span>
            <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
          </button>
          {open ? (
            <div
              role="listbox"
              className="scrollbar-sleek absolute top-full right-0 z-20 mt-1 max-h-64 w-64 overflow-y-auto rounded-lg border border-floating-border bg-popover p-1 shadow-floating"
            >
              {editing?.draft ? (
                <div className="border-b border-border px-2 pt-1 pb-1.5 text-xs">
                  <DraftText draft={editing.draft} cursor={editing.cursor} />
                </div>
              ) : null}
              {control.options.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  role="option"
                  aria-selected={option.value === (editing?.option ?? control.value)}
                  data-selected={option.value === (editing?.option ?? control.value)}
                  className={cn(
                    'jump-palette-item flex w-full items-center gap-2 rounded-md border border-transparent px-2 py-1 text-left text-xs hover:bg-accent/60',
                    control.mono && 'font-mono'
                  )}
                  onMouseDown={keepTerminalFocus}
                  onClick={() => change(option.value)}
                >
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate">{option.label}</span>
                    {option.detail ? (
                      <span className="truncate font-sans text-2xs text-muted-foreground">
                        {option.detail}
                      </span>
                    ) : null}
                  </span>
                  {option.value === control.value ? <Check className="size-3.5 shrink-0" /> : null}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      )
    }
    case 'number': {
      const label = control.labels[String(control.value)]
      const shown =
        typeof label === 'string'
          ? label
          : `${control.value}${control.unit ? ` ${control.unit}` : ''}`
      const step = (direction: 1 | -1): void => {
        const next = control.value + direction * control.step
        change(Math.min(control.max ?? next, Math.max(control.min ?? next, next)))
      }
      return (
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t('components.terminal-pane.tsp.prefs.decrease', 'Decrease')}
            disabled={disabled || (control.min !== undefined && control.value <= control.min)}
            onMouseDown={keepTerminalFocus}
            onClick={() => step(-1)}
          >
            <Minus />
          </Button>
          <span className="min-w-12 text-center text-xs tabular-nums">{shown}</span>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t('components.terminal-pane.tsp.prefs.increase', 'Increase')}
            disabled={disabled || (control.max !== undefined && control.value >= control.max)}
            onMouseDown={keepTerminalFocus}
            onClick={() => step(1)}
          >
            <Plus />
          </Button>
        </div>
      )
    }
    case 'text': {
      const draft = editing?.draft ?? control.value
      return (
        <button
          type="button"
          disabled={disabled}
          className={cn(
            FIELD_CLASS,
            'w-56 cursor-text',
            control.mono && 'font-mono',
            open && 'border-ring ring-2 ring-ring/30'
          )}
          onMouseDown={keepTerminalFocus}
          onClick={edit}
        >
          {open ? (
            // One bullet per UTF-16 unit keeps the caret offset valid.
            <DraftText
              draft={control.secret ? '•'.repeat(draft.length) : draft}
              cursor={editing?.cursor}
            />
          ) : control.value ? (
            <span className="truncate">
              {control.secret ? '•'.repeat(Math.min(12, control.value.length)) : control.value}
            </span>
          ) : (
            <span className="truncate text-muted-foreground">{control.placeholder}</span>
          )}
        </button>
      )
    }
    case 'keys':
      return (
        <span className="flex flex-wrap justify-end gap-1.5">
          {control.keys.map((chord) => (
            <ShortcutKeyCombo
              key={chord.join('+')}
              size="compact"
              keys={tspKeyCaps(chord).map((key) => tspKeyLabel(key))}
            />
          ))}
        </span>
      )
    case 'multi':
      return (
        <div className="flex max-w-80 flex-wrap justify-end gap-1">
          {control.options.map((option) => {
            const on = control.values.includes(option.value)
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={on}
                title={option.detail}
                disabled={disabled}
                className={cn(
                  'h-6 rounded-full border px-2 text-xs transition-colors disabled:opacity-50',
                  on
                    ? 'border-border bg-secondary text-secondary-foreground'
                    : 'border-dashed border-border text-muted-foreground hover:text-foreground'
                )}
                onMouseDown={keepTerminalFocus}
                onClick={() =>
                  change(
                    on
                      ? control.values.filter((value) => value !== option.value)
                      : [...control.values, option.value]
                  )
                }
              >
                {option.label}
              </button>
            )
          })}
        </div>
      )
    case 'action':
      return (
        <Button
          size="xs"
          variant="outline"
          disabled={disabled}
          onMouseDown={keepTerminalFocus}
          onClick={() => send({ ev: 'action', id: nodeId, act: control.act, item: row.id })}
        >
          {control.label}
        </Button>
      )
  }
}
