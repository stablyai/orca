import { useState, type ReactElement } from 'react'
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
  const preview = summarizeCommandHoverPreview(command)

  if (!preview) {
    return children
  }

  return (
    <Tooltip
      open={disabled ? false : open}
      onOpenChange={(nextOpen) => setOpen(disabled ? false : nextOpen)}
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
      {disabled ? null : (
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
              data-native-chat-command-tooltip-preview=""
              className="m-0 line-clamp-4 overflow-hidden whitespace-pre-wrap break-words font-mono text-chat-code leading-snug text-popover-foreground"
            >
              {preview.text}
            </pre>
            {preview.truncated && canExpand ? (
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
