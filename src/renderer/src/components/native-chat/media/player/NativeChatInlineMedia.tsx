import { useContext, useEffect, useRef, useState } from 'react'
import { Maximize2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useTranslate } from '@/i18n/use-translate'
import { basename } from '@/lib/path'
import { filePreviewForPath } from '../../../../../../shared/file-preview/file-preview-kind'
import { MEDIA_PREVIEW_MAX_BYTES } from '../../../../../../shared/file-preview/media-mime-types'
import { formatBytes } from '../../../../../../shared/text/format-bytes'
import { resolveNativeChatFileLink } from '../../links/actions/native-chat-file-link'
import { openNativeChatMediaFile } from '../../links/actions/use-native-chat-file-link-click'
import { observeTranscriptVisibility } from '../images/native-chat-image-visibility'
import {
  NativeChatMarkdownImageOwnerContext,
  nativeChatImageFileLinkContext
} from '../images/native-chat-markdown-image-owner'
import { hasRemoteRuntimeOwner } from '@/runtime/files/runtime-file-routing'
import { NativeChatAudioTimeline } from './NativeChatAudioTimeline'
import { useNativeChatInlineMedia } from './use-native-chat-inline-media'

/** A player for an audio or video file a message names. Drawn inside a paragraph, so spans only. */
export function NativeChatInlineMedia({
  href,
  title
}: {
  href: string
  title?: string
}): React.JSX.Element {
  const t = useTranslate()
  const owner = useContext(NativeChatMarkdownImageOwnerContext)
  const boxRef = useRef<HTMLSpanElement>(null)
  const playerRef = useRef<HTMLVideoElement>(null)
  const [near, setNear] = useState(false)
  // A browser has no range scheme: it downloads the whole file, so the reader asks first.
  const [wanted, setWanted] = useState(() => !isWebClientLocation())
  const [unplayableSrc, setUnplayableSrc] = useState<string>()
  const visible = owner?.isVisible ?? true
  const fileContext = nativeChatImageFileLinkContext(owner)
  const path = resolveNativeChatFileLink(href, fileContext)?.absolutePath
  const { media, retry } = useNativeChatInlineMedia(
    path,
    owner?.runtimeContext ?? null,
    near && wanted
  )
  useEffect(() => {
    const element = boxRef.current
    if (!element || near) {
      return
    }
    return observeTranscriptVisibility(element, (nextNear) => {
      if (nextNear) {
        setNear(true)
      }
    })
  }, [near])
  useEffect(() => {
    if (!visible) {
      playerRef.current?.pause()
    }
  }, [visible])

  const name = title?.trim() || basename(path ?? '')
  const audio = filePreviewForPath(path ?? '')?.kind === 'audio'
  const openLabel = t('components.native-chat.media.openInViewer', 'Open in viewer')
  const src = media?.status === 'ready' && media.src !== unplayableSrc ? media.src : undefined
  const problem = !path
    ? t('components.native-chat.media.playerFailed', 'Couldn’t load this file.')
    : !media || src
      ? null
      : media.status === 'ready'
        ? t(
            'components.native-chat.media.playerUnsupported',
            'This file can’t be played here. Its format may not be supported.'
          )
        : media.status === 'missing'
          ? t('components.native-chat.media.playerMissing', 'File not found.')
          : media.status === 'too-large'
            ? t(
                'components.native-chat.media.playerTooLarge',
                'Too large to play in the chat (over {{max}}).',
                { max: formatBytes(MEDIA_PREVIEW_MAX_BYTES) }
              )
            : t('components.native-chat.media.playerFailed', 'Couldn’t load this file.')

  const expand =
    fileContext && path ? (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label={openLabel}
            onClick={(event) => {
              boxRef.current?.querySelector<HTMLMediaElement>('video, audio')?.pause()
              openNativeChatMediaFile(href, fileContext, event.currentTarget)
            }}
          >
            <Maximize2 />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {openLabel}
        </TooltipContent>
      </Tooltip>
    ) : null

  return (
    <span
      ref={boxRef}
      data-native-chat-inline-media=""
      className="my-1.5 block w-full max-w-xl overflow-hidden rounded-xl border border-border/70 bg-card/40 shadow-xs"
    >
      <span className="flex h-9 items-center gap-2 border-b border-border/60 bg-muted/30 pr-1.5 pl-3">
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground">
          {name}
        </span>
        {expand}
      </span>
      {problem ? (
        <span
          role="status"
          className="flex items-center gap-2 px-3 py-2 text-sm text-muted-foreground"
        >
          <span className="min-w-0 flex-1">{problem}</span>
          {path && media?.status !== 'too-large' ? (
            <Button
              variant="outline"
              size="xs"
              onClick={() => {
                setUnplayableSrc(undefined)
                retry()
              }}
            >
              {t('common.retry', 'Retry')}
            </Button>
          ) : null}
        </span>
      ) : !wanted ? (
        <span className="flex px-3 py-2">
          <Button variant="outline" size="xs" onClick={() => setWanted(true)}>
            {t('components.native-chat.media.loadPlayer', 'Load')}
          </Button>
        </span>
      ) : audio ? (
        <span className="flex items-center gap-2 py-1 pr-3 pl-1.5">
          <NativeChatAudioTimeline
            src={src}
            name={name}
            visible={visible}
            drawOnPlay={!!owner?.runtimeContext && hasRemoteRuntimeOwner(owner.runtimeContext)}
            onError={() => setUnplayableSrc(src)}
          />
        </span>
      ) : (
        <video
          ref={playerRef}
          src={src}
          controls
          preload="metadata"
          playsInline
          aria-label={name}
          onError={() => setUnplayableSrc(src)}
          className="block max-h-96 min-h-40 w-full bg-media-canvas"
        />
      )}
    </span>
  )
}
