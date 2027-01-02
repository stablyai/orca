import { useCallback, useRef } from 'react'
import { runOnFieldLeave } from '@/components/ui/run-on-field-leave'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { basename } from '@/lib/path'
import { useTranslate } from '@/i18n/use-translate'
import { renamedFileName } from '#shared/file-names/renamed-file-name'
import { TabRenameInput } from '../strip/TabRenameInput'

/** One rename of a file tab: mounted when it starts, gone when it is saved or cancelled. */
export function EditorFileTabRenameField({
  filePath,
  onRename,
  onClose,
  onReturnFocus
}: {
  filePath: string
  onRename: (newName: string) => Promise<void>
  onClose: () => void
  /** A key ended the edit, so the editor takes the keyboard back, after the rename if there is one. */
  onReturnFocus: (rename: Promise<void> | null) => void
}): React.JSX.Element {
  const t = useTranslate()
  const inputRef = useRef<HTMLInputElement>(null)
  const focusFrameRef = useRef<number | null>(null)
  // Closing unmounts the focused input, whose trailing blur must not save a second time.
  const endedRef = useRef(false)

  const end = (save: boolean): Promise<void> | null => {
    const newName =
      save && !endedRef.current && inputRef.current
        ? renamedFileName(inputRef.current.value, basename(filePath))
        : null
    endedRef.current = true
    onClose()
    return newName ? onRename(newName) : null
  }

  const setInput = useCallback(
    (input: HTMLInputElement | null) => {
      if (focusFrameRef.current !== null) {
        cancelAnimationFrame(focusFrameRef.current)
        focusFrameRef.current = null
      }
      inputRef.current = input
      if (!input) {
        return
      }
      // Wait for the input's tab layout before focusing and selecting its text.
      focusFrameRef.current = requestAnimationFrame(() => {
        focusFrameRef.current = null
        input.focus()
        const dotIndex = basename(filePath).lastIndexOf('.')
        if (dotIndex > 0) {
          input.setSelectionRange(0, dotIndex)
        } else {
          input.select()
        }
      })
    },
    [filePath]
  )

  return (
    <TabRenameInput
      ref={setInput}
      aria-label={t('auto.components.tab.bar.EditorFileTab.3da7445c84', 'Rename file {{value0}}', {
        value0: basename(filePath)
      })}
      defaultValue={basename(filePath)}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        // IME candidate confirmation must not commit the rename.
        if (isImeCompositionKeyDown(e) || (e.key !== 'Enter' && e.key !== 'Escape')) {
          return
        }
        e.preventDefault()
        e.stopPropagation()
        onReturnFocus(end(e.key === 'Enter'))
      }}
      onBlur={(event) => runOnFieldLeave(event.currentTarget, () => void end(true))}
    />
  )
}
