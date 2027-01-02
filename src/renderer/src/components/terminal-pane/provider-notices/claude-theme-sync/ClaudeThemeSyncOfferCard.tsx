import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { IntroCardFrame } from '@/components/ui/IntroCardFrame'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useCornerCardTurn } from '@/lib/notifications/corner-card-turns'
import { trackPromoCard, useTrackPromoCardShown } from '@/lib/notifications/promo-card-telemetry'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { appStoreActions } from '@/store/actions'
import { selectProactiveSurfaceBusy } from '@/store/onboarding/onboarding-settled-gate'
import { useAppStoreFieldsWhen, useAppStoreKey } from '@/store/use-app-store-keys'
import { whenAgentTerminalAppears } from '../agent-presence/agent-terminal-presence'

const HEADING_ID = 'claude-theme-sync-offer-heading'

/** Offers theme sync once Claude Code has run in an Orca terminal; settled when answered. */
export function ClaudeThemeSyncOfferHost({
  nudgesAllowed
}: {
  nudgesAllowed: boolean
}): React.JSX.Element | null {
  const [answered, setAnswered] = useState(false)
  const pending = useAppStoreKey(
    'settings',
    (settings) =>
      !answered &&
      nudgesAllowed &&
      !isPairedWebClientWindow() &&
      settings?.claudeCodeThemeSyncOffer === 'pending'
  )
  const [claudeRan, setClaudeRan] = useState(false)
  useEffect(
    () =>
      pending && !claudeRan
        ? whenAgentTerminalAppears('claude', () => setClaudeRan(true))
        : undefined,
    [pending, claudeRan]
  )
  const busy = useAppStoreFieldsWhen(
    pending,
    ['activeContextualTourId', 'activeModal', 'contextualToursOnboardingVisible'],
    selectProactiveSurfaceBusy,
    false
  )
  const shown = useCornerCardTurn('claude-theme-sync', pending && claudeRan && !busy)
  useTrackPromoCardShown('claude-theme-sync', shown)
  return shown ? (
    <ClaudeThemeSyncOfferCard
      onAnswer={(accepted) => {
        setAnswered(true)
        answer(accepted)
      }}
    />
  ) : null
}

function answer(accepted: boolean): void {
  trackPromoCard('claude-theme-sync', accepted ? 'accepted' : 'dismissed')
  void appStoreActions.updateSettings({ claudeCodeThemeSyncOffer: 'settled' })
  if (!accepted) {
    return
  }
  appStoreActions.updateSettingsOrThrow({ claudeCodeThemeSync: true }).catch(() =>
    toast.error(
      translate('terminal.claudeThemeSyncOffer.failed', 'Could not turn on Claude Code theme sync'),
      {
        description: translate(
          'terminal.claudeThemeSyncOffer.failedDescription',
          'Turn it on in Settings.'
        )
      }
    )
  )
}

export function ClaudeThemeSyncOfferCard({
  onAnswer
}: {
  onAnswer: (accepted: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const decline = t('terminal.claudeThemeSyncOffer.decline', 'No thanks')
  return (
    <IntroCardFrame headingId={HEADING_ID} closeLabel={decline} onClose={() => onAnswer(false)}>
      <div className="px-[18px] pt-4 pb-4">
        <h2 id={HEADING_ID} className="text-sm leading-snug font-semibold">
          {t('terminal.claudeThemeSyncOffer.title', 'Match Claude Code to your Orca theme?')}
        </h2>
        <p className="mt-1.5 text-[13px] leading-relaxed text-(--notice-description)">
          {t(
            'terminal.claudeThemeSyncOffer.description',
            'Claude Code on this computer would use your terminal colors and follow theme changes, including outside Orca. You can change this in Settings.'
          )}
        </p>
        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          <Button
            {...keepPaneFocusPressProps}
            variant="ghost"
            size="sm-notice"
            onClick={() => onAnswer(false)}
          >
            {decline}
          </Button>
          <Button {...keepPaneFocusPressProps} size="sm-notice" onClick={() => onAnswer(true)}>
            {t('terminal.claudeThemeSyncOffer.accept', 'Match theme')}
          </Button>
        </div>
      </div>
    </IntroCardFrame>
  )
}
