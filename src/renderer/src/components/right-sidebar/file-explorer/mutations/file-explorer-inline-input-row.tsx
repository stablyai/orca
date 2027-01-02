import { runOnFieldLeave } from '@/components/ui/run-on-field-leave'
import React, { useCallback, useRef } from 'react'
import { File } from 'lucide-react'
import { FolderIcon } from '@/components/icons/FileTypeIcon'
import {
  isImeCompositionKeyDown,
  useImeEnterGestureOwnership
} from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useTranslate } from '@/i18n/use-translate'
import { fileExplorerIndent } from '../tree/file-explorer-indent'
import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'

export type InlineInput = {
  parentPath: string
  type: 'file' | 'folder' | 'rename'
  depth: number
  existingName?: string
  existingPath?: string
  existingIsDirectory?: boolean
  operationOwner?: TreeNode['operationOwner']
}

export function InlineInputRow({
  depth,
  inlineInput,
  onSubmit,
  onCancel
}: {
  depth: number
  inlineInput: InlineInput
  onSubmit: (value: string) => void
  onCancel: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const inputRef = useRef<HTMLInputElement>(null)
  const blurTimeout = useRef<ReturnType<typeof setTimeout> | null>(null)
  const submitted = useRef(false)
  const imeEnter = useImeEnterGestureOwnership()
  // Refocus during menu-close grace so temporary focus restoration cannot dismiss the empty input.
  const focusSettled = useRef(false)
  const focusFrame = useRef<number | null>(null)
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const refocusFrame = useRef<number | null>(null)
  const inlineInputKey = [
    inlineInput.type,
    inlineInput.parentPath,
    inlineInput.depth,
    inlineInput.existingPath ?? '',
    inlineInput.existingName ?? ''
  ].join('\0')

  const cancelRefocusFrame = useCallback((): void => {
    if (refocusFrame.current !== null) {
      cancelAnimationFrame(refocusFrame.current)
      refocusFrame.current = null
    }
  }, [])

  const scheduleInputRefocus = useCallback((): void => {
    cancelRefocusFrame()
    refocusFrame.current = requestAnimationFrame(() => {
      refocusFrame.current = null
      inputRef.current?.focus()
    })
  }, [cancelRefocusFrame])

  const clearInlineInputTimers = useCallback(() => {
    if (focusFrame.current !== null) {
      cancelAnimationFrame(focusFrame.current)
      focusFrame.current = null
    }
    cancelRefocusFrame()
    if (blurTimeout.current) {
      clearTimeout(blurTimeout.current)
      blurTimeout.current = null
    }
    if (settleTimer.current) {
      clearTimeout(settleTimer.current)
      settleTimer.current = null
    }
  }, [cancelRefocusFrame])

  const setInputRef = useCallback(
    (el: HTMLInputElement | null): void => {
      inputRef.current = el
      clearInlineInputTimers()
      // Keyed remounts skip blur; composition ownership must not outlive the element.
      imeEnter.reset()
      if (!el) {
        return
      }

      submitted.current = false
      focusSettled.current = false

      // Schedule focus after any pending focus-restore from menu close
      focusFrame.current = requestAnimationFrame(() => {
        focusFrame.current = null
        if (inputRef.current !== el) {
          return
        }
        el.focus()
        if (inlineInput.type === 'rename' && inlineInput.existingName) {
          const dotIndex = inlineInput.existingIsDirectory
            ? -1
            : inlineInput.existingName.lastIndexOf('.')
          if (dotIndex > 0) {
            el.setSelectionRange(0, dotIndex)
          } else {
            el.select()
          }
        }
        // Treat blur as intentional only after menu-close focus management settles.
        settleTimer.current = setTimeout(() => {
          settleTimer.current = null
          focusSettled.current = true
        }, 200)
      })
    },
    [
      clearInlineInputTimers,
      imeEnter,
      inlineInput.existingIsDirectory,
      inlineInput.existingName,
      inlineInput.type
    ]
  )

  const clearBlurTimeout = useCallback(() => {
    if (blurTimeout.current) {
      clearTimeout(blurTimeout.current)
      blurTimeout.current = null
    }
  }, [])

  const submit = useCallback(
    (value: string) => {
      if (submitted.current) {
        return
      }
      submitted.current = true
      clearBlurTimeout()
      onSubmit(value)
    },
    [onSubmit, clearBlurTimeout]
  )

  return (
    <div
      className="flex items-center w-full h-[26px] px-2 gap-1"
      style={{ paddingLeft: fileExplorerIndent(depth) }}
    >
      <span className="size-3 shrink-0" />
      {inlineInput.type === 'folder' ? (
        <FolderIcon open={false} className="size-3 shrink-0 text-muted-foreground" />
      ) : (
        <File className="size-3 shrink-0 text-muted-foreground" />
      )}
      <input
        key={inlineInputKey}
        ref={setInputRef}
        aria-label={
          inlineInput.type === 'rename'
            ? t('auto.components.right.sidebar.FileExplorerRow.fc747429bf', 'Rename')
            : inlineInput.type === 'folder'
              ? t('auto.components.right.sidebar.FileExplorerRow.f61af83316', 'New Folder')
              : t('auto.components.right.sidebar.FileExplorerRow.37c875d827', 'New File')
        }
        className="flex-1 min-w-0 bg-transparent text-xs text-foreground outline-none border border-ring rounded-sm px-1"
        defaultValue={inlineInput.type === 'rename' ? inlineInput.existingName : ''}
        onKeyDown={(e) => {
          // Leave composing keys, including the IME's Enter and Escape, to the input method.
          if (imeEnter.ownsKeyDown(e) || imeEnter.isComposing() || isImeCompositionKeyDown(e)) {
            return
          }
          if (e.key === 'Enter') {
            e.preventDefault()
            submit(e.currentTarget.value)
          } else if (e.key === 'Escape') {
            clearBlurTimeout()
            submitted.current = true
            onCancel()
          }
        }}
        onCompositionStart={() => imeEnter.setComposing(true)}
        onCompositionEnd={() => imeEnter.setComposing(false)}
        onFocus={clearBlurTimeout}
        onBlur={(e) => {
          imeEnter.reset()
          const field = e.currentTarget
          runOnFieldLeave(field, () => {
            // Refocus only during menu-close grace; afterward commit on blur, since relatedTarget cannot distinguish Radix cleanup from row clicks.
            if (!focusSettled.current) {
              scheduleInputRefocus()
              return
            }
            const { value } = field
            blurTimeout.current = setTimeout(() => {
              blurTimeout.current = null
              submit(value)
            }, 150)
          })
        }}
      />
    </div>
  )
}
