import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDownToLine, Check, Copy } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import { isMacPlatform } from '@/lib/keyboard/native-chat-shortcut'
import { countNativeChatPasteLines } from '#shared/native-chat/input/composer/native-chat-pasted-text-card'

type Props = {
  text: string
  disabled?: boolean
  onClose: () => void
  onSave: (nextText: string) => void
  onMoveToMessage?: (nextText: string) => void
}

export function NativeChatPastedTextEditDialog({
  text,
  disabled = false,
  onClose,
  onSave,
  onMoveToMessage
}: Props): React.JSX.Element {
  const t = useTranslate()
  const [value, setValue] = useState(text)
  const [copied, setCopied] = useState(false)
  const copiedTimerRef = useRef<number | null>(null)
  const copySeqRef = useRef(0)
  const composingRef = useRef(false)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)

  useEffect(
    () => () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current)
      }
    },
    []
  )

  const lineCount = useMemo(() => countNativeChatPasteLines(value), [value])
  const lineLabel =
    lineCount === 1
      ? t('components.native-chat.composer.pastedTextLineCountOne', '1 line')
      : t('components.native-chat.composer.pastedTextLineCount', '{{count}} lines', {
          count: lineCount
        })

  const handleSave = useCallback(() => {
    if (disabled) {
      return
    }
    onSave(value)
    onClose()
  }, [disabled, onClose, onSave, value])

  const handleCopy = useCallback(() => {
    const seq = ++copySeqRef.current
    void copyClipboardText({
      text: value,
      failureMessage: t('components.native-chat.composerWorkspace.copyFailed', 'Failed to copy')
    }).then((written) => {
      if (!written || copySeqRef.current !== seq) {
        return
      }
      setCopied(true)
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current)
      }
      copiedTimerRef.current = window.setTimeout(() => {
        copiedTimerRef.current = null
        setCopied(false)
      }, 1500)
    })
  }, [t, value])

  const handleChange = (nextValue: string): void => {
    copySeqRef.current += 1
    setValue(nextValue)
    if (copied) {
      setCopied(false)
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current)
        copiedTimerRef.current = null
      }
    }
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) {
      return
    }
    const mod = isMacPlatform() ? event.metaKey : event.ctrlKey
    if (mod && event.key === 'Enter') {
      event.preventDefault()
      handleSave()
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onClose()
        }
      }}
    >
      <DialogContent
        surface="panel"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          const field = textareaRef.current
          if (field) {
            field.focus({ preventScroll: true })
            field.setSelectionRange(field.value.length, field.value.length)
          }
        }}
        className="flex h-[72vh] max-h-[calc(100vh-3rem)] min-h-72 w-[calc(100vw-2rem)] max-w-2xl flex-col overflow-hidden sm:max-w-2xl"
      >
        <div className="shrink-0 border-b border-border px-4 py-3">
          <DialogHeader className="text-left">
            <div className="flex items-baseline gap-2 pr-8">
              <DialogTitle size="compact">
                {t('components.native-chat.composer.pastedTextLabel', 'Pasted text')}
              </DialogTitle>
              <DialogDescription size="compact">{lineLabel}</DialogDescription>
            </div>
          </DialogHeader>
        </div>
        <div className="flex min-h-0 flex-1 flex-col p-3">
          <textarea
            ref={textareaRef}
            value={value}
            readOnly={disabled}
            onChange={(event) => handleChange(event.target.value)}
            onCompositionStart={() => {
              composingRef.current = true
            }}
            onCompositionEnd={() => {
              composingRef.current = false
            }}
            onKeyDown={handleKeyDown}
            spellCheck={false}
            aria-label={t('components.native-chat.composer.pastedTextLabel', 'Pasted text')}
            className="scrollbar-sleek min-h-0 w-full flex-1 resize-none rounded-md border border-border bg-input p-3 font-mono text-chat-code leading-relaxed text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </div>
        <DialogFooter
          variant="bar"
          className="shrink-0 flex-row flex-wrap items-center justify-between sm:justify-between"
        >
          <div className="flex flex-wrap items-center gap-1">
            {onMoveToMessage ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={disabled}
                onClick={() => {
                  if (disabled) {
                    return
                  }
                  onMoveToMessage(value)
                  onClose()
                }}
              >
                <ArrowDownToLine className="size-3.5" />
                {t('components.native-chat.composer.movePastedToMessage', 'Move to message')}
              </Button>
            ) : null}
            <Button type="button" variant="ghost" size="sm" onClick={handleCopy}>
              {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
              {copied
                ? t('components.native-chat.composer.pastedTextCopied', 'Copied')
                : t('components.native-chat.composer.copyPastedText', 'Copy')}
            </Button>
          </div>
          <div className="ml-auto flex items-center gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button type="button" size="sm" disabled={disabled} onClick={handleSave}>
              {value.trim() === ''
                ? t('components.native-chat.composer.removePastedTextShort', 'Remove')
                : t('common.save', 'Save')}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
