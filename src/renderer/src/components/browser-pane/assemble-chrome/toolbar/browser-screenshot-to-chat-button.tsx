import { Camera, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { BrowserChromeScreenshotToChat } from './browser-annotate-tool-button'

/** One-click capture of the pane's viewport into the workspace's chat composer, beside Draw. */
export function BrowserScreenshotToChatButton({
  screenshotToChat,
  disabled
}: {
  screenshotToChat: BrowserChromeScreenshotToChat
  /** Blank tabs and open pickers have nothing to capture. */
  disabled?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('browser.toolbar.screenshotToChat', 'Screenshot to chat')
  const busy = screenshotToChat.capturing
  return (
    <span className="inline-flex shrink-0">
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            size="icon-xs"
            variant="muted-field-icon"
            onClick={() => {
              if (disabled || busy) {
                return
              }
              void screenshotToChat.captureScreenshotToChat()
            }}
            disabled={disabled || busy}
            aria-label={label}
            aria-busy={busy || undefined}
            data-browser-screenshot-to-chat
          >
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Camera className="size-3.5" />}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {label}
        </TooltipContent>
      </Tooltip>
    </span>
  )
}
