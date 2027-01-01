import * as React from 'react'
import { flushSync } from 'react-dom'
import { Pencil } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'

const LINE_BREAK = /\r\n|\r|\n/

type BeforePaste = { value: string; start: number; end: number; pasted: string }

type SecretValueFieldProps = Pick<
  React.ComponentProps<typeof Input>,
  | 'id'
  | 'className'
  | 'placeholder'
  | 'disabled'
  | 'maxLength'
  | 'autoComplete'
  | 'aria-label'
  | 'aria-invalid'
> & {
  value: string
  shown: boolean
  /** The value may have several lines. */
  lines: boolean
  onValueChange: (next: string) => void
}

/** A password field. Hidden lines are never in the page: CSS dots would still be read out in full. */
export function SecretValueField({
  value,
  shown,
  lines,
  onValueChange,
  className,
  maxLength,
  placeholder,
  ...props
}: SecretValueFieldProps): React.JSX.Element {
  const t = useTranslate()
  const fieldRef = React.useRef<HTMLInputElement | HTMLTextAreaElement | null>(null)
  const beforePasteRef = React.useRef<BeforePaste | null>(null)
  const hasLines = lines && LINE_BREAK.test(value)
  const [editingLines, setEditingLines] = React.useState(false)
  // Kept until the field is left: swapping it while typing would end the browser's undo.
  const wantsEditingLines = shown && (hasLines || editingLines)
  if (editingLines !== wantsEditingLines) {
    setEditingLines(wantsEditingLines)
  }

  const setValue = (next: string, start: number, end: number): void => {
    flushSync(() => onValueChange(next))
    const field = fieldRef.current
    field?.focus()
    // A caret at the end would scroll the line count out of a narrow field.
    field?.setSelectionRange(field.readOnly ? 0 : start, field.readOnly ? 0 : end)
  }
  const forgetPaste = (): void => {
    beforePasteRef.current = null
  }
  // The browser's own undo ends where the field changes kind.
  const undoPaste = (event: React.KeyboardEvent): void => {
    const before = beforePasteRef.current
    const undo =
      event.key.toLowerCase() === 'z' &&
      (event.metaKey || event.ctrlKey) &&
      !event.shiftKey &&
      !event.altKey
    if (undo && before && before.pasted === value) {
      event.preventDefault()
      forgetPaste()
      setEditingLines(false)
      setValue(before.value, before.start, before.end)
    }
  }

  if (hasLines && !shown) {
    return (
      <>
        <Input
          {...props}
          ref={(field) => {
            fieldRef.current = field
          }}
          readOnly
          density="row"
          className={className}
          value={t('ui.secretValue.lines', '{{count}} lines, hidden', {
            count: value.replace(/(?:\r\n|\r|\n)$/, '').split(LINE_BREAK).length,
            defaultValue_one: '{{count}} line, hidden'
          })}
          onKeyDown={undoPaste}
          onBlur={forgetPaste}
        />
        <Button
          type="button"
          variant="muted-field-icon"
          size="icon-xs"
          disabled={props.disabled}
          aria-label={t('ui.secretValue.replace', 'Replace value')}
          onClick={() => setValue('', 0, 0)}
        >
          <Pencil className="size-3.5" />
        </Button>
      </>
    )
  }
  if (wantsEditingLines) {
    return (
      <Textarea
        {...props}
        ref={(field) => {
          fieldRef.current = field
        }}
        variant="code"
        density="small"
        spellCheck={false}
        autoCorrect="off"
        autoCapitalize="off"
        className={cn(
          className,
          'block h-auto max-h-[calc(7lh+0.5rem)] min-h-0 resize-none [field-sizing:content]'
        )}
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        onPaste={(event) => {
          const { value: shownText, selectionStart, selectionEnd } = event.currentTarget
          const pasted = event.clipboardData.getData('text')
          const line = pasted.replace(/^[\r\n]+|[\r\n]+$/g, '')
          const rest = shownText.slice(0, selectionStart) + shownText.slice(selectionEnd)
          // A token copied as a whole line stays one line, as in the one-line field.
          if (line !== pasted && !LINE_BREAK.test(rest + line)) {
            event.preventDefault()
            // Unlike setting the value, this keeps the browser's undo.
            document.execCommand('insertText', false, line)
          }
        }}
        onKeyDown={(event) => {
          undoPaste(event)
          if (
            event.key === 'Enter' &&
            !event.shiftKey &&
            !hasLines &&
            !isImeCompositionKeyDown(event)
          ) {
            event.preventDefault()
            event.currentTarget.form?.requestSubmit()
          }
        }}
        onBlur={(event) => {
          forgetPaste()
          // Still the active element when only the window lost the keyboard.
          if (document.activeElement !== event.currentTarget) {
            setEditingLines(false)
          }
        }}
      />
    )
  }
  return (
    <Input
      {...props}
      ref={(field) => {
        fieldRef.current = field
      }}
      variant="code"
      data-secret-value=""
      type={shown ? 'text' : 'password'}
      className={className}
      value={value}
      maxLength={maxLength}
      placeholder={placeholder}
      onChange={(event) => onValueChange(event.target.value)}
      onPaste={(event) => {
        const pasted = event.clipboardData.getData('text').replace(/\r\n?/g, '\n')
        // Breaks around a single line come from copying a whole line; the value has one line.
        if (!lines || !LINE_BREAK.test(pasted.trim())) {
          return
        }
        event.preventDefault()
        const start = event.currentTarget.selectionStart ?? value.length
        const end = event.currentTarget.selectionEnd ?? value.length
        const head = value.slice(0, start) + pasted
        const next = head + value.slice(end)
        setValue(next, head.length, head.length)
        beforePasteRef.current = { value, start, end, pasted: next }
      }}
    />
  )
}
