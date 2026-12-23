import type { RefObject } from 'react'
import { Camera, Loader2, PictureInPicture2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { FrameView } from '../../../../../shared/agent-session/live-voice-frame'
import { voiceFrameStatus } from './voice-frame-status'
export function VoiceCameraRail({
  frame,
  spinner,
  pending,
  open,
  focus,
  start,
  discard,
  idle,
  live,
  toggleLive
}: {
  frame: FrameView
  spinner: boolean
  pending: boolean
  open: RefObject<HTMLButtonElement | null>
  focus: RefObject<HTMLButtonElement | null>
  start: () => void
  discard: () => void
  idle: boolean
  live: boolean
  toggleLive: () => void
}) {
  const { phase, image } = frame
  const shared = phase === 'sent'
  const t = useTranslate()
  const label = t('components.native-chat.liveVoice.frame.share', 'Share a frame')
  const liveLabel = live
    ? t('components.native-chat.liveVoice.frame.closePreview', 'Close camera preview')
    : t('components.native-chat.liveVoice.frame.livePreview', 'Live camera')
  return (
    <div className="mt-1 flex items-center justify-end gap-2">
      <span role="status" className="mr-auto flex items-center gap-1 text-xs text-muted-foreground">
        {spinner && pending && (
          <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
        )}
        {shared && image && (
          <img
            alt=""
            className="size-8 rounded-sm object-contain"
            src={`data:image/jpeg;base64,${image}`}
          />
        )}
        {voiceFrameStatus(t, phase)}
      </span>
      {pending && (
        <Button ref={focus} variant="ghost" size="xs" onClick={() => discard()}>
          {t('components.native-chat.liveVoice.frame.stop', 'Cancel frame')}
        </Button>
      )}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant={live ? 'secondary' : 'ghost'}
            size="icon-xs"
            aria-label={liveLabel}
            aria-pressed={live}
            onClick={toggleLive}
          >
            <PictureInPicture2 className="size-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top">{liveLabel}</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            ref={open}
            variant="ghost"
            size="icon-xs"
            aria-label={label}
            disabled={pending || !idle || live}
            onClick={() => void start()}
          >
            <Camera className="size-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top">{label}</TooltipContent>
      </Tooltip>
    </div>
  )
}
