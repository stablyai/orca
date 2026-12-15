import { useEffect, useMemo, useState } from 'react'
import { Image as ImageIcon, Maximize2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import type { SwarmScreenshotRef } from '../../../../../shared/antigravity-swarm/antigravity-swarm-types'

type SwarmFrameGalleryProps = {
  frames: readonly SwarmScreenshotRef[]
  loadFrameDataUrl: (framePath: string) => Promise<string | null>
  onJumpToSeq?: (seq: number) => void
}

function FrameThumbnail({
  frame,
  loadFrameDataUrl,
  onExpand,
  onJumpToSeq
}: {
  frame: SwarmScreenshotRef
  loadFrameDataUrl: (framePath: string) => Promise<string | null>
  onExpand: (frame: SwarmScreenshotRef, dataUrl: string) => void
  onJumpToSeq?: (seq: number) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [dataUrl, setDataUrl] = useState<string | null>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')

  useEffect(() => {
    let cancelled = false
    setStatus('loading')
    void loadFrameDataUrl(frame.path).then((url) => {
      if (cancelled) {
        return
      }
      if (url) {
        setDataUrl(url)
        setStatus('ready')
      } else {
        setDataUrl(null)
        setStatus('error')
      }
    })
    return () => {
      cancelled = true
    }
  }, [frame.path, loadFrameDataUrl])

  return (
    <div className="flex flex-col overflow-hidden rounded-lg border border-border bg-card">
      <div className="relative flex h-28 items-center justify-center overflow-hidden bg-muted/30">
        {status === 'ready' && dataUrl ? (
          <button
            type="button"
            className="group relative flex size-full cursor-pointer items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            aria-label={t('components.native-chat.swarm.frames.expand', 'Preview {{caption}}', {
              caption: frame.caption || `#${frame.seq}`
            })}
            onClick={() => onExpand(frame, dataUrl)}
          >
            <img
              src={dataUrl}
              alt={frame.caption || `#${frame.seq}`}
              className="size-full object-cover"
            />
            <span className="absolute right-1.5 bottom-1.5 inline-flex size-6 items-center justify-center rounded-md bg-media-surface text-media-paper-foreground opacity-85 transition-opacity group-hover:opacity-100">
              <Maximize2 aria-hidden className="size-3" />
            </span>
          </button>
        ) : status === 'loading' ? (
          <span className="text-muted-foreground">
            <LoadingSpinner className="size-4" />
          </span>
        ) : (
          <div className="flex flex-col items-center gap-1 px-2 text-center text-2xs text-muted-foreground">
            <ImageIcon aria-hidden className="size-4" />
            <span>
              {t('components.native-chat.swarm.frames.unavailable', 'Preview unavailable')}
            </span>
          </div>
        )}
      </div>

      <div className="flex items-center justify-between gap-2 px-2.5 py-1.5">
        <span className="min-w-0 flex-1 truncate text-xs text-foreground">
          {frame.caption || t('components.native-chat.swarm.frames.untitled', 'Screenshot')}
        </span>
        {frame.seq > 0 && onJumpToSeq ? (
          <Button
            type="button"
            variant="ghost"
            size="xs-compact"
            className="shrink-0"
            onClick={() => onJumpToSeq(frame.seq)}
          >
            #{frame.seq}
          </Button>
        ) : null}
      </div>
    </div>
  )
}

export function SwarmFrameGallery({
  frames,
  loadFrameDataUrl,
  onJumpToSeq
}: SwarmFrameGalleryProps): React.JSX.Element | null {
  const t = useTranslate()
  const [lightbox, setLightbox] = useState<{ frame: SwarmScreenshotRef; dataUrl: string } | null>(
    null
  )

  const uniqueFrames = useMemo(() => {
    const seen = new Set<string>()
    return frames.filter((frame) => {
      if (!frame.path || seen.has(frame.path)) {
        return false
      }
      seen.add(frame.path)
      return true
    })
  }, [frames])

  useEffect(() => {
    if (!lightbox) {
      return undefined
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setLightbox(null)
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [lightbox])

  if (uniqueFrames.length === 0) {
    return null
  }

  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
          {t('components.native-chat.swarm.frames.heading', 'Flagged screenshots')}
        </h3>
        <span className="text-2xs text-muted-foreground tabular-nums">{uniqueFrames.length}</span>
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
        {uniqueFrames.map((frame) => (
          <FrameThumbnail
            key={`${frame.seq}:${frame.path}`}
            frame={frame}
            loadFrameDataUrl={loadFrameDataUrl}
            onExpand={(selected, dataUrl) => setLightbox({ frame: selected, dataUrl })}
            onJumpToSeq={onJumpToSeq}
          />
        ))}
      </div>

      {lightbox ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={
            lightbox.frame.caption ||
            t('components.native-chat.swarm.frames.preview', 'Screenshot preview')
          }
          className="fixed inset-0 z-50 flex items-center justify-center bg-media-scrim p-4"
          onClick={() => setLightbox(null)}
        >
          <div
            className="flex max-h-full max-w-4xl flex-col overflow-hidden rounded-xl border border-border bg-card shadow-floating"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 border-b border-border px-3 py-2">
              <span className="min-w-0 truncate text-sm font-medium text-foreground">
                {lightbox.frame.caption || `#${lightbox.frame.seq}`}
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                {lightbox.frame.seq > 0 && onJumpToSeq ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => {
                      const seq = lightbox.frame.seq
                      setLightbox(null)
                      onJumpToSeq(seq)
                    }}
                  >
                    #{lightbox.frame.seq}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t('components.native-chat.swarm.close', 'Close')}
                  onClick={() => setLightbox(null)}
                >
                  <X aria-hidden />
                </Button>
              </div>
            </div>
            <div className="scrollbar-sleek flex min-h-0 flex-1 items-center justify-center overflow-auto bg-background p-3">
              <img
                src={lightbox.dataUrl}
                alt={lightbox.frame.caption || `#${lightbox.frame.seq}`}
                className="max-h-[75vh] max-w-full rounded-md object-contain"
              />
            </div>
          </div>
        </div>
      ) : null}
    </section>
  )
}
