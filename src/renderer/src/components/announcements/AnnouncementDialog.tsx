import { useRef, useState } from 'react'
import { ArrowUpRight, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type {
  AnnouncementDemoSlide,
  RemoteAnnouncement
} from '#shared/announcements/remote-announcement'
import { ON_IMAGE_CLOSE, useShowsPicture } from './AnnouncementContent'
import { AnnouncementDemo } from './AnnouncementDemo'

function SlideText({
  demo,
  active
}: {
  demo: Pick<AnnouncementDemoSlide, 'title' | 'body'>
  active: boolean
}) {
  const title = 'text-lg leading-snug font-semibold'
  const body = 'mt-1 text-sm text-muted-foreground'
  return active ? (
    <div className="[grid-area:1/1]">
      <DialogTitle className={title}>{demo.title}</DialogTitle>
      <DialogDescription className={demo.body ? body : 'sr-only'}>
        {demo.body ?? demo.title}
      </DialogDescription>
    </div>
  ) : (
    <div aria-hidden="true" className="invisible [grid-area:1/1]">
      <p className={title}>{demo.title}</p>
      {demo.body && <p className={body}>{demo.body}</p>}
    </div>
  )
}

/** A carousel of what shipped, one demo at a time; it never moves on by itself. */
export function AnnouncementDialog({
  announcement: { badge, action, title, body },
  demos,
  open,
  onAction,
  onClose
}: {
  announcement: RemoteAnnouncement
  demos: readonly AnnouncementDemoSlide[]
  open: boolean
  onAction: () => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const showsPicture = useShowsPicture()
  const next = useRef<HTMLButtonElement>(null)
  const [index, setIndex] = useState(0)
  const [failed, setFailed] = useState<readonly string[]>([])
  const last = Math.max(0, demos.length - 1)
  const current = Math.min(index, last)
  const media = demos[current]?.media
  const showsMedia = media && showsPicture(media) && !failed.includes(media)
  const go = (to: number): void => setIndex(Math.max(0, Math.min(last, to)))
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        size="flush"
        showCloseButton={false}
        className="max-h-[calc(100dvh-4rem)] overflow-y-auto rounded-xl scrollbar-sleek sm:max-w-[520px]"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          next.current?.focus()
        }}
        onKeyDown={(event) => {
          if (event.target instanceof HTMLVideoElement) {
            return
          }
          if (event.key === 'ArrowRight') {
            go(current + 1)
          } else if (event.key === 'ArrowLeft') {
            go(current - 1)
          }
        }}
      >
        {showsMedia && (
          <div className="p-1.5 pb-0">
            <div className="relative aspect-video overflow-hidden rounded-lg">
              <AnnouncementDemo
                key={media}
                media={media}
                onError={() => setFailed((seen) => [...seen, media])}
              />
            </div>
          </div>
        )}
        <div
          className={cn(
            'min-w-0 px-6 pb-5 [overflow-wrap:anywhere]',
            showsMedia ? 'pt-4' : 'pt-12'
          )}
        >
          {(badge || action) && (
            <div className="mb-1 flex items-center justify-between gap-3 text-xs text-muted-foreground">
              <span className="min-w-0">{badge}</span>
              {action && (
                <Button
                  variant="link"
                  size="inline"
                  className="h-auto max-w-full whitespace-normal text-xs"
                  onClick={onAction}
                >
                  {action.label}
                  <ArrowUpRight className="size-3.5" aria-hidden="true" />
                </Button>
              )}
            </div>
          )}
          {current === 0 &&
            demos.length > 0 &&
            (title !== demos[0].title || (body && body !== demos[0].body)) && (
              <div className="mb-3 border-b border-border pb-3">
                {title !== demos[0].title && <p className="text-sm font-semibold">{title}</p>}
                {body && body !== demos[0].body && (
                  <p className="text-sm text-muted-foreground">{body}</p>
                )}
              </div>
            )}
          <div className="grid" aria-live="polite">
            {!demos.length && <SlideText demo={{ title, body }} active />}
            {demos.map((demo, slide) => (
              <SlideText key={slide} demo={demo} active={slide === current} />
            ))}
          </div>
          <div className="mt-5 flex items-center gap-2">
            {last > 0 && (
              <div className="-ml-1 flex">
                {demos.map((demo, slide) => (
                  <button
                    key={slide}
                    type="button"
                    aria-label={demo.title}
                    aria-current={slide === current ? 'step' : undefined}
                    onClick={() => go(slide)}
                    className="group/dot grid h-6 cursor-pointer place-items-center rounded-sm px-1 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span
                      className={cn(
                        'h-1.5 rounded-full transition-all motion-reduce:transition-none',
                        slide === current
                          ? 'w-4 bg-foreground'
                          : 'w-1.5 bg-foreground/25 group-hover/dot:bg-foreground/50'
                      )}
                    />
                  </button>
                ))}
              </div>
            )}
            <div className="ml-auto flex gap-2">
              {current > 0 && (
                <Button variant="ghost" size="sm" onClick={() => go(current - 1)}>
                  {t('announcements.back', 'Back')}
                </Button>
              )}
              <Button
                ref={next}
                size="sm"
                onClick={current === last ? onClose : () => go(current + 1)}
              >
                {current === last
                  ? t('announcements.gotIt', 'Got it')
                  : t('announcements.next', 'Next')}
              </Button>
            </div>
          </div>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs-round"
          aria-label={t('announcements.dismiss', 'Dismiss')}
          onClick={onClose}
          className={cn('absolute top-3.5 right-3.5', showsMedia && ON_IMAGE_CLOSE)}
        >
          <X />
        </Button>
      </DialogContent>
    </Dialog>
  )
}
