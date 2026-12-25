import { useCallback, useRef, useState } from 'react'
import { useNativeChatPaneLifetimeEffect } from '../../pane/ownership/native-chat-pane-lifetime'
import { Check, Copy } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { toCodeClipboardText } from '@/lib/clipboard/clipboard-line-endings'

/** Use Electron clipboard IPC for reliable copying in renderer contexts; show inline success without a toast. */
export function NativeChatCopyButton({
  text,
  label: copyLabel,
  platformLineEndings = false,
  showTooltip = false,
  className
}: {
  text: string
  /** What this button copies, when it is not the whole message. */
  label?: string
  platformLineEndings?: boolean
  showTooltip?: boolean
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const [copied, setCopied] = useState(false)
  const resetTimerRef = useRef<number | null>(null)

  useNativeChatPaneLifetimeEffect(
    useCallback(() => {
      return () => {
        if (resetTimerRef.current !== null) {
          window.clearTimeout(resetTimerRef.current)
        }
      }
    }, [])
  )

  const handleCopy = useCallback(async () => {
    try {
      await window.api.ui.writeClipboardText(platformLineEndings ? toCodeClipboardText(text) : text)
      setCopied(true)
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current)
      }
      resetTimerRef.current = window.setTimeout(() => {
        resetTimerRef.current = null
        setCopied(false)
      }, 1500)
    } catch {
      /* best-effort: clipboard can reject when unfocused */
    }
  }, [platformLineEndings, text])

  const label = copied
    ? t('components.native-chat.copyMessage.copied', 'Copied')
    : (copyLabel ?? t('components.native-chat.copyMessage.copy', 'Copy message'))

  const button = (
    <button
      type="button"
      onClick={handleCopy}
      aria-label={label}
      title={showTooltip ? undefined : label}
      className={cn(
        'flex size-6 shrink-0 items-center justify-center rounded-md text-chat-foreground-faint transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        className,
        // After className, so a caller's tone never hides the copied check.
        copied && 'text-status-success'
      )}
    >
      {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
    </button>
  )
  if (!showTooltip) {
    return button
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
