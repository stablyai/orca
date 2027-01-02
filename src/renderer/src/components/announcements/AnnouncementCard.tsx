import { useId, useState } from 'react'
import { ArrowRight, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { NoticeCloseButton } from '@/components/ui/notice-close-button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { RemoteAnnouncement } from '#shared/announcements/remote-announcement'
import { AnnouncementImage, ON_IMAGE_CLOSE, useShowsPicture } from './AnnouncementContent'

type CardProps = {
  announcement: RemoteAnnouncement
  /** Null when there is nothing to open. */
  onOpen: (() => void) | null
  onClose: () => void
}
type LookProps = CardProps & { headingId: string; onImageError: () => void }

function SeeWhatsNew(props: Pick<React.ComponentProps<typeof Button>, 'size' | 'onClick'>) {
  const t = useTranslate()
  return <Button {...props}>{t('announcements.open', 'See what’s new')}</Button>
}

/** Closing a sidebar card, and opening one that has no room for a button. */
function CardControls({
  headingId,
  onOpen,
  onClose,
  closeClassName
}: Pick<LookProps, 'headingId' | 'onOpen' | 'onClose'> & { closeClassName?: string }) {
  const t = useTranslate()
  return (
    <>
      {onOpen && (
        <button
          type="button"
          aria-labelledby={headingId}
          onClick={onOpen}
          className="absolute inset-0 cursor-pointer rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        />
      )}
      <Button
        type="button"
        variant="ghost"
        size="icon-xs-round"
        aria-label={t('announcements.dismiss', 'Dismiss')}
        onClick={onClose}
        className={cn(
          'absolute top-1.5 right-1.5 text-muted-foreground opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100',
          closeClassName
        )}
      >
        <X />
      </Button>
    </>
  )
}

/** Full-bleed artwork with only the title on it, for pictures drawn with a calm lower edge. */
function CoverCard({ announcement, headingId, onOpen, onClose, onImageError }: LookProps) {
  return (
    <section
      aria-labelledby={headingId}
      className="group relative overflow-hidden rounded-xl border border-border bg-black text-white shadow-xs"
    >
      <AnnouncementImage
        src={announcement.image}
        onError={onImageError}
        className="aspect-[16/10.5] max-h-56"
      />
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1/2 bg-linear-to-t from-black to-transparent" />
      <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between gap-2.5 p-3">
        <h2
          id={headingId}
          className="line-clamp-2 text-[13px] leading-snug font-semibold [overflow-wrap:anywhere]"
        >
          {announcement.title}
        </h2>
        {onOpen && <ArrowRight className="size-3.5 shrink-0" aria-hidden="true" />}
      </div>
      <CardControls
        headingId={headingId}
        onOpen={onOpen}
        onClose={onClose}
        closeClassName={ON_IMAGE_CLOSE}
      />
    </section>
  )
}

/** One layout, with or without a picture. */
function SidebarCard({ announcement, headingId, onOpen, onClose, onImageError }: LookProps) {
  const { image, badge, title, body } = announcement
  return (
    <section
      aria-labelledby={headingId}
      className="group relative rounded-xl border border-border bg-(--notice-surface) text-foreground shadow-xs"
    >
      {image && (
        <div className="p-1 pb-0">
          <AnnouncementImage
            src={image}
            onError={onImageError}
            className="aspect-video max-h-[min(13rem,35dvh)] rounded-lg"
          />
        </div>
      )}
      <div className="px-3 py-2.5">
        <h2
          id={headingId}
          className="line-clamp-2 pr-5 text-[13px] leading-snug font-semibold [overflow-wrap:anywhere]"
        >
          {title}
        </h2>
        {body && (
          <p className="mt-0.5 line-clamp-3 [overflow-wrap:anywhere] text-xs leading-normal text-muted-foreground">
            {body}
          </p>
        )}
        {(badge || onOpen) && (
          <div className="mt-2 flex min-h-6 items-center justify-between gap-3 text-2xs text-muted-foreground">
            <span className="truncate">{badge}</span>
            {onOpen && <SeeWhatsNew size="xs" onClick={onOpen} />}
          </div>
        )}
      </div>
      <CardControls
        headingId={headingId}
        onOpen={null}
        onClose={onClose}
        closeClassName={
          image ? cn('top-2.5 right-2.5', ON_IMAGE_CLOSE) : 'bg-(--notice-surface) hover:bg-accent'
        }
      />
    </section>
  )
}

/** Bottom-right notice, for the few announcements worth reaching over the workspace. */
function CornerCard({ announcement, headingId, onOpen, onClose, onImageError }: LookProps) {
  const t = useTranslate()
  const { image, badge, title, body } = announcement
  return (
    <div
      data-paints-over-native-views=""
      className="animate-in fade-in-0 motion-safe:slide-in-from-bottom-3"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          onClose()
        }
      }}
    >
      <Card size="notice" role="complementary" aria-labelledby={headingId} className="relative">
        <NoticeCloseButton label={t('announcements.dismiss', 'Dismiss')} onClick={onClose} />
        {image && (
          <div className="p-1 pb-0">
            <AnnouncementImage
              src={image}
              onError={onImageError}
              className="aspect-video rounded-lg"
            />
          </div>
        )}
        <div className="px-4 pt-3 pb-4">
          <h2
            id={headingId}
            className="line-clamp-2 text-base leading-snug font-semibold [overflow-wrap:anywhere]"
          >
            {title}
          </h2>
          {body && (
            <p className="mt-1 line-clamp-3 [overflow-wrap:anywhere] text-[13px] leading-normal text-(--notice-description)">
              {body}
            </p>
          )}
          <div className="mt-3.5 flex min-h-8 items-center justify-between gap-3 text-xs text-(--notice-description)">
            <span className="truncate">{badge}</span>
            {onOpen && <SeeWhatsNew size="sm-notice" onClick={onOpen} />}
          </div>
        </div>
      </Card>
    </div>
  )
}

export function AnnouncementCard({ announcement, onOpen, onClose }: CardProps): React.JSX.Element {
  const headingId = useId()
  const [brokenImage, setBrokenImage] = useState<string | null>(null)
  const { design, image } = announcement
  const showsPicture = useShowsPicture()
  const shownImage = image && image !== brokenImage && showsPicture(image) ? image : undefined
  const Look =
    design === 'corner' ? CornerCard : design === 'cover' && shownImage ? CoverCard : SidebarCard
  return (
    <Look
      announcement={{ ...announcement, image: shownImage }}
      headingId={headingId}
      onOpen={onOpen}
      onClose={onClose}
      onImageError={() => setBrokenImage(image ?? null)}
    />
  )
}
