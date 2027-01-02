import { ArrowRight, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { IntroCardFrame } from '@/components/ui/IntroCardFrame'
import { pressOnce } from './press-once'
import { UnifiedSidebarIntroHero } from './UnifiedSidebarIntroHero'

const HEADING_ID = 'unified-sidebar-intro-heading'

/** One-time offer of the launcher and the sidebar that comes with it. */
export function UnifiedSidebarIntroCard({
  saving,
  onPreview,
  onDismiss
}: {
  saving: boolean
  onPreview: () => void
  onDismiss: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const notNow = t('settings.sidebarSections.intro.notNow', 'Not now')
  return (
    <IntroCardFrame
      headingId={HEADING_ID}
      closeLabel={notNow}
      disabled={saving}
      onClose={onDismiss}
    >
      <div className="overflow-hidden rounded-t-xl">
        <UnifiedSidebarIntroHero />
      </div>
      <div className="px-[18px] pt-4 pb-4">
        <div className="mb-1.5 inline-flex items-center gap-1.5 text-2xs font-medium text-unread">
          <Sparkles className="size-3" aria-hidden="true" />
          {t('appRail.intro.eyebrow', 'New in Orca')}
        </div>
        <h2 id={HEADING_ID} className="text-[16px] leading-snug font-semibold tracking-[-0.02em]">
          {t('sidebar.unified.intro.title', 'Start anywhere, follow in Threads')}
        </h2>
        <p className="mt-1.5 text-[13px] leading-relaxed text-(--notice-description)">
          {t(
            'sidebar.unified.intro.body',
            'Type a task and pick where it runs. The new Threads view lists your chats from every workspace.'
          )}
        </p>
        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          <Button disabled={saving} variant="ghost" size="sm-notice" onClick={pressOnce(onDismiss)}>
            {notNow}
          </Button>
          <Button disabled={saving} size="sm-notice" onClick={pressOnce(onPreview)}>
            {t('settings.sidebarSections.intro.preview', 'Try it')}
            <ArrowRight className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      </div>
    </IntroCardFrame>
  )
}
