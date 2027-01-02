import { useEffect } from 'react'
import { recordAppRailIntroShown } from './app-rail-intro-actions'
import { ArrowRight, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { NoticeCloseButton } from '@/components/ui/notice-close-button'
import { useTranslate } from '@/i18n/use-translate'
import { AppRailIntroHeroVisual } from './AppRailIntroHeroVisual'

const HEADING_ID = 'app-rail-intro-heading'

/** The one-time announcement, in the notification stack. Nonblocking: nothing behind it waits on it. */
export function AppRailIntroCard({
  onPreview,
  onDismiss
}: {
  onPreview: () => void
  onDismiss: () => void
}): React.JSX.Element {
  const t = useTranslate()
  useEffect(recordAppRailIntroShown, [])
  return (
    <div
      data-app-rail-intro-card=""
      data-paints-over-native-views=""
      className="animate-in fade-in-0 motion-safe:slide-in-from-bottom-3"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          onDismiss()
        }
      }}
    >
      <Card
        size="notice"
        role="complementary"
        aria-labelledby={HEADING_ID}
        className="relative overflow-visible"
      >
        <NoticeCloseButton label={t('appRail.intro.notNow', 'Not now')} onClick={onDismiss} />
        <div className="overflow-hidden rounded-t-xl">
          <AppRailIntroHeroVisual />
        </div>
        <div className="px-[18px] pt-4 pb-4">
          <div className="mb-1.5 inline-flex items-center gap-1.5 text-[11px] font-medium text-unread">
            <Sparkles className="size-3" aria-hidden="true" />
            {t('appRail.intro.eyebrow', 'New in Orca')}
          </div>
          <h2 id={HEADING_ID} className="text-[16px] leading-snug font-semibold tracking-[-0.02em]">
            {t('appRail.intro.title', 'Meet the App rail')}
          </h2>
          <p className="mt-1.5 text-[13px] leading-relaxed text-(--notice-description)">
            {t(
              'appRail.intro.body',
              'Every page one click away, and an Activity inbox that tells you the moment an agent needs you.'
            )}
          </p>
          <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
            <Button variant="ghost" size="sm-notice" onClick={onDismiss}>
              {t('appRail.intro.notNow', 'Not now')}
            </Button>
            <Button size="sm-notice" onClick={onPreview}>
              {t('appRail.intro.preview', 'Preview it')}
              <ArrowRight className="size-3.5" aria-hidden="true" />
            </Button>
          </div>
        </div>
      </Card>
    </div>
  )
}
