import { Loader2, Scan } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

/** Captures a native screen region; the draft keeps the same chips and removal behavior as a paste. */
export function NativeChatScreenshotButton({
  disabled,
  capturing = false,
  uploadsBeforeSend = false,
  onScreenshot
}: {
  disabled?: boolean
  capturing?: boolean
  uploadsBeforeSend?: boolean
  onScreenshot: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = capturing
    ? t('components.native-chat.composer.screenshotCapturing', 'Capturing screenshot…')
    : uploadsBeforeSend
      ? t(
          'components.native-chat.composer.screenshotRemote',
          'Capture screen region (uploads to remote chat before Send)'
        )
      : t('components.native-chat.composer.screenshot', 'Capture screen region')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          disabled={disabled || capturing}
          onClick={onScreenshot}
          className="pointer-coarse:size-11"
        >
          {capturing ? <Loader2 className="size-4 animate-spin" /> : <Scan className="size-4" />}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
