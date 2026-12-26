import { useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { summarizeCommandHoverPreview } from '../../../../../../shared/native-chat/tools/native-chat-command-hover-preview'

type Props = {
  command: string | null
  disabled?: boolean
  canExpand?: boolean
  children: ReactElement
}

export function NativeChatCommandTooltip({
  command,
  disabled = false,
  canExpand = false,
  children
}: Props): ReactElement {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [visuallyClipped, setVisuallyClipped] = useState(false)
  const previewRef = useRef<HTMLPreElement | null>(null)
  const preview = summarizeCommandHoverPreview(command)
  const previewText = preview?.text ?? null
  const previewTruncated = preview?.truncated ?? false
  const isOpen = !disabled && preview !== null && open

  useLayoutEffect(() => {
    const el = previewRef.current
    if (!isOpen || !canExpand || previewText === null || previewTruncated || !el) {
      setVisuallyClipped(false)
      return
    }
    const updateClipped = (): void => {
      setVisuallyClipped(el.scrollHeight > el.clientHeight + 1)
    }
    updateClipped()
    if (typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(updateClipped)
    observer.observe(el)
    return () => observer.disconnect()
  }, [canExpand, isOpen, previewText, previewTruncated])

  return (
    <Tooltip
      open={isOpen}
      onOpenChange={(nextOpen) => setOpen(disabled || !preview ? false : nextOpen)}
      disableHoverableContent
    >
      <TooltipTrigger
        asChild
        onClick={() => setOpen(false)}
        onFocus={(event) => {
          // Child links inside the row own their own focus semantics.
          if (event.target !== event.currentTarget) {
            event.preventDefault()
          }
        }}
      >
        {children}
      </TooltipTrigger>
      {disabled || !preview ? null : (
        <TooltipContent
          variant="tab-preview"
          wrap="normal"
          showArrow={false}
          side="top"
          align="start"
          sideOffset={6}
          data-native-chat-command-tooltip=""
          className="w-auto max-w-[min(28rem,calc(100vw-2rem))] text-left"
        >
          <div className="space-y-1.5">
            <pre
              ref={previewRef}
              data-native-chat-command-tooltip-preview=""
              className="m-0 line-clamp-4 overflow-hidden whitespace-pre-wrap break-words font-mono text-chat-code leading-snug text-popover-foreground"
            >
              {preview.text}
            </pre>
            {(preview.truncated || visuallyClipped) && canExpand ? (
              <div className="border-t border-border/60 pt-1 font-sans text-2xs text-muted-foreground">
                {t(
                  'components.native-chat.tool.clickToExpandCommand',
                  'Click to view full command'
                )}
              </div>
            ) : null}
          </div>
        </TooltipContent>
      )}
    </Tooltip>
  )
}
