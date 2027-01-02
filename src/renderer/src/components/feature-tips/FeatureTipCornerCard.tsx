import { ArrowRight, Lightbulb, Sparkles } from 'lucide-react'
import { IntroCardFrame } from '@/components/sidebar/unified-intro/IntroCardFrame'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { useFeatureTipShortcut } from './FeatureTipKeycaps'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import type { FeatureTip } from '#shared/feature-education/feature-tips'
import { getLocalizedFeatureTipCopy } from './feature-tip-localized-copy'

/** A tip's short form in the notification stack; its button opens the tip's full dialog. */
export function FeatureTipCornerCard({
  tip,
  onShowMe,
  onDismiss
}: {
  tip: FeatureTip
  onShowMe: () => void
  onDismiss: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const headingId = `feature-tip-corner-${tip.id}`
  const isHabit = tip.id === 'cmd-j-palette' || tip.id === 'voice-dictation'
  const copy = getLocalizedFeatureTipCopy(tip)
  const shortcut = useFeatureTipShortcut('worktree.palette')
  const [titleStart = '', ...titleRest] = copy.title.split('<shortcut>')
  const notNow = t('settings.sidebarSections.intro.notNow', 'Not now')
  return (
    <IntroCardFrame headingId={headingId} closeLabel={notNow} onClose={onDismiss}>
      <div className="px-[18px] pt-4 pb-4">
        <div className="mb-1.5 inline-flex items-center gap-1.5 text-2xs font-medium text-unread">
          {isHabit ? (
            <Lightbulb className="size-3" aria-hidden="true" />
          ) : (
            <Sparkles className="size-3" aria-hidden="true" />
          )}
          {isHabit ? t('featureTips.eyebrowTip', 'Tip') : t('appRail.intro.eyebrow', 'New in Orca')}
        </div>
        <h2 id={headingId} className="text-base leading-snug font-semibold">
          {titleStart}
          {titleRest.length > 0 ? (
            <>
              <ShortcutKeyCombo
                keys={shortcut.keys}
                doubleTap={shortcut.doubleTap}
                size="compact"
              />
              {titleRest.join('')}
            </>
          ) : null}
        </h2>
        <p className="mt-1.5 text-[13px] leading-relaxed text-(--notice-description)">
          {copy.description}
        </p>
        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          <Button {...keepPaneFocusPressProps} variant="ghost" size="sm-notice" onClick={onDismiss}>
            {notNow}
          </Button>
          <Button {...keepPaneFocusPressProps} size="sm-notice" onClick={onShowMe}>
            {t('featureTips.showMe', 'Show me')}
            <ArrowRight className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      </div>
    </IntroCardFrame>
  )
}
