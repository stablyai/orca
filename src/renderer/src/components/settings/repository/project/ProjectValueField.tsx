import { useImperativeHandle, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import { cn } from '@/lib/class-names'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'

type FieldElement = HTMLInputElement | HTMLTextAreaElement

type ProjectValueFieldProps = Pick<
  React.ComponentProps<typeof Input>,
  | 'id'
  | 'placeholder'
  | 'autoFocus'
  | 'disabled'
  | 'readOnly'
  | 'aria-invalid'
  | 'aria-describedby'
  | 'density'
> & {
  value: string
  adornment?: 'none' | 'trailing'
  hidden?: boolean
  fieldRef?: React.RefObject<FieldElement | null>
  onValueChange: (next: string) => void
  onSubmit: () => void
  onCancel?: () => void
  onBlur?: (event: React.FocusEvent<FieldElement>) => void
}

/** One line until the value has line breaks, which an <input> replaces with spaces. */
export function ProjectValueField({
  value,
  hidden = false,
  fieldRef,
  density,
  adornment,
  onValueChange,
  onSubmit,
  onCancel,
  ...props
}: ProjectValueFieldProps): React.JSX.Element {
  const [openedMultiline] = useState(() => /[\r\n]/.test(value))
  const [pastedMultiline, setPastedMultiline] = useState(false)
  const multiline = openedMultiline || pastedMultiline
  if (pastedMultiline && value === '') {
    setPastedMultiline(false)
  }
  const inputRef = useRef<HTMLInputElement>(null)
  const areaRef = useRef<HTMLTextAreaElement>(null)
  useImperativeHandle<FieldElement | null, FieldElement | null>(
    fieldRef,
    () => areaRef.current ?? inputRef.current
  )

  const fieldProps = {
    ...props,
    value,
    variant: 'code' as const,
    onChange: (event: { target: { value: string } }) => {
      const next = event.target.value
      if (next || !pastedMultiline) {
        onValueChange(next)
        return
      }
      flushSync(() => onValueChange(next))
      inputRef.current?.focus()
    },
    onKeyDown: (event: React.KeyboardEvent) => {
      if (event.nativeEvent.isComposing) {
        return
      }
      if (multiline ? isScreenSubmitShortcut(event) : event.key === 'Enter') {
        event.preventDefault()
        onSubmit()
      } else if (event.key === 'Escape' && onCancel) {
        event.preventDefault()
        onCancel()
      }
    }
  }

  if (multiline) {
    return (
      <Textarea
        {...fieldProps}
        ref={areaRef}
        spellCheck={false}
        density={density === 'compact' ? 'compact' : 'small'}
        adornment={adornment}
        className={cn(
          'block max-h-[calc(7lh+0.5rem)] min-h-0 resize-none [field-sizing:content]',
          hidden && '[-webkit-text-security:disc]'
        )}
      />
    )
  }
  return (
    <Input
      {...fieldProps}
      ref={inputRef}
      type={hidden ? 'password' : 'text'}
      density={density}
      adornment={adornment}
      onPaste={(event) => {
        const pasted = event.clipboardData.getData('text').replace(/\r\n?/g, '\n')
        const { readOnly, selectionStart, selectionEnd } = event.currentTarget
        // Line breaks after a copied line are not part of the value, and an <input> drops them.
        if (readOnly || !pasted.trimEnd().includes('\n')) {
          return
        }
        event.preventDefault()
        const before = value.slice(0, selectionStart ?? value.length) + pasted
        flushSync(() => {
          setPastedMultiline(true)
          onValueChange(before + value.slice(selectionEnd ?? value.length))
        })
        areaRef.current?.focus()
        areaRef.current?.setSelectionRange(before.length, before.length)
      }}
    />
  )
}
