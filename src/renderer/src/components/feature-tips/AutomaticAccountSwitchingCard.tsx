import { useEffect, useEffectEvent, useRef, useState, type JSX } from 'react'
import { Trans } from 'react-i18next'
import { ArrowLeftRight, Check, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { NoticeCloseButton } from '@/components/ui/notice-close-button'
import { usePrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import { useMountedRef } from '@/hooks/useMountedRef'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useAppStore } from '@/store'
import { AUTOMATIC_ACCOUNT_SWITCHING_CARD_SEEN_ID } from '../../../../shared/feature-education/feature-tips'
import {
  enableAutomaticAccountSwitchingFromCard,
  openAutomaticAccountSwitchingSettings,
  trackAutomaticAccountSwitchingCard
} from './automatic-account-switching-card-actions'

const AUTO_DISMISS_MS = 12_000
const EXIT_ANIMATION_MS = 150

type Stage = 'prompt' | 'saving' | 'done'

// Many app-level dialogs keep their own state outside activeModal; open ones portal into body.
// Only body's own children count, matching the observer and ignoring hidden pane-local overlays.
const OPEN_APP_DIALOG =
  'body > [role="dialog"], body > [role="alertdialog"], body > [data-radix-popper-content-wrapper] > [role="dialog"]'
const hasOpenDialog = (): boolean => document.querySelector(OPEN_APP_DIALOG) !== null

/** Whether any dialog is open, watched only while `watching` (dialogs portal into body). */
function useOpenDialogWhile(watching: boolean): boolean {
  const [open, setOpen] = useState(hasOpenDialog)
  useEffect(() => {
    if (!watching) {
      return
    }
    const update = (): void => setOpen(hasOpenDialog())
    update()
    const observer = new MutationObserver(update)
    observer.observe(document.body, { childList: true })
    return () => observer.disconnect()
  }, [watching])
  return open
}

/** Offers automatic account switching to people with 2+ saved accounts for one agent. */
export function AutomaticAccountSwitchingCard({
  onClose
}: {
  onClose: () => void
}): JSX.Element | null {
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const prefersReducedMotion = usePrefersReducedMotion()
  const switchingOn = useAppStore((s) => s.settings?.automaticAccountSwitching === true)
  const blocked = useAppStore(
    (s) =>
      s.activeModal !== 'none' ||
      s.contextualToursBlockingSurfaceVisible ||
      s.contextualToursOnboardingVisible ||
      Boolean(s.activeContextualTourId)
  )
  const [appeared, setAppeared] = useState(false)
  const dialogOpen = useOpenDialogWhile(!appeared)
  // Waits out onboarding, tours and any open dialog before first appearing, then stays put so its state survives.
  if (!appeared && !blocked && !dialogOpen) {
    setAppeared(true)
  }
  const [stage, setStage] = useState<Stage>('prompt')
  const [exiting, setExiting] = useState(false)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const exitTimerRef = useRef<number | null>(null)
  // Set synchronously so clicks during the exit animation, or a second same-tick event, do nothing.
  const closingRef = useRef(false)

  const leave = (): void => {
    if (closingRef.current) {
      return
    }
    closingRef.current = true
    if (prefersReducedMotion) {
      onClose()
      return
    }
    setExiting(true)
    exitTimerRef.current = window.setTimeout(onClose, EXIT_ANIMATION_MS)
  }
  const dismiss = (): void => {
    if (stage !== 'prompt' || closingRef.current) {
      return
    }
    trackAutomaticAccountSwitchingCard('dismissed')
    leave()
  }
  useEffect(() => {
    if (!appeared) {
      return
    }
    const { featureTipsSeenIds, markFeatureTipsSeen } = useAppStore.getState()
    // Seen ids persist, so a remount (e.g. the shell hidden and shown again) never re-counts the card.
    if (featureTipsSeenIds.includes(AUTOMATIC_ACCOUNT_SWITCHING_CARD_SEEN_ID)) {
      return
    }
    markFeatureTipsSeen([AUTOMATIC_ACCOUNT_SWITCHING_CARD_SEEN_ID])
    trackAutomaticAccountSwitchingCard('shown')
  }, [appeared])

  const leaveFromEffect = useEffectEvent(leave)
  const dismissFromEffect = useEffectEvent(dismiss)
  useEffect(
    () => () => {
      if (exitTimerRef.current !== null) {
        window.clearTimeout(exitTimerRef.current)
      }
    },
    []
  )

  useEffect(() => {
    // Turned on elsewhere, e.g. in Settings, so the offer is moot.
    if (switchingOn && stage === 'prompt') {
      leaveFromEffect()
    }
  }, [switchingOn, stage])

  useEffect(() => {
    if (stage !== 'done' || hovered || focused) {
      return
    }
    const timer = setTimeout(leaveFromEffect, AUTO_DISMISS_MS)
    return () => clearTimeout(timer)
  }, [stage, hovered, focused])

  useEffect(() => {
    if (!appeared || stage === 'saving') {
      return
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      // Why: menus, dialogs and the chat composer consume Escape with preventDefault but still bubble here.
      if (event.key === 'Escape' && !event.defaultPrevented && !isImeOwnedKeyboardEvent(event)) {
        if (stage === 'done') {
          leaveFromEffect()
        } else {
          dismissFromEffect()
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [appeared, stage])

  const handleEnable = async (): Promise<void> => {
    if (stage !== 'prompt' || closingRef.current) {
      return
    }
    setStage('saving')
    const saved = await enableAutomaticAccountSwitchingFromCard()
    if (saved) {
      trackAutomaticAccountSwitchingCard('enabled')
    }
    if (!mountedRef.current) {
      return
    }
    if (saved) {
      setStage('done')
    } else {
      leave()
    }
  }

  const handleOpenSettings = (): void => {
    onClose()
    openAutomaticAccountSwitchingSettings()
  }

  const animationClass = prefersReducedMotion
    ? ''
    : exiting
      ? 'animate-update-card-exit'
      : 'animate-update-card-enter'
  const dismissLabel = t('featureTips.automaticAccountSwitching.dismiss', 'Dismiss')

  if (!appeared) {
    return null
  }
  if (stage === 'done') {
    return (
      <div className={exiting ? animationClass : undefined}>
        <Card
          size="notice"
          role="status"
          aria-live="polite"
          aria-labelledby="automatic-account-switching-done-heading"
          className="relative"
          onPointerEnter={() => setHovered(true)}
          onPointerLeave={() => setHovered(false)}
          onFocus={() => setFocused(true)}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) {
              setFocused(false)
            }
          }}
        >
          <NoticeCloseButton label={dismissLabel} onClick={leave} />
          <div className="flex flex-col gap-2.5 p-3.5">
            <div className="flex items-center gap-2">
              <span className="flex size-4.5 items-center justify-center rounded-full bg-status-success-background text-status-success">
                <Check className="size-3" aria-hidden="true" />
              </span>
              <h3 id="automatic-account-switching-done-heading" className="text-sm font-semibold">
                {t('featureTips.automaticAccountSwitching.doneTitle', 'Automatic switching is on')}
              </h3>
            </div>
            <p className="text-sm text-muted-foreground">
              <Trans
                i18n={i18n}
                i18nKey="featureTips.automaticAccountSwitching.changeInSettings"
                defaults="Change it anytime in <settings>Settings › Accounts</settings>."
                components={{
                  settings: (
                    <button
                      type="button"
                      onClick={handleOpenSettings}
                      className="inline appearance-none border-0 bg-transparent p-0 font-medium text-foreground underline decoration-foreground/30 underline-offset-2 transition-colors hover:decoration-foreground focus-visible:outline-none focus-visible:decoration-foreground"
                    />
                  )
                }}
              />
            </p>
          </div>
        </Card>
      </div>
    )
  }

  const saving = stage === 'saving'
  // The wrapper owns the motion; Card keeps its own.
  return (
    <div className={animationClass}>
      <Card
        size="notice"
        role="complementary"
        aria-labelledby="automatic-account-switching-heading"
        className="relative"
      >
        <NoticeCloseButton label={dismissLabel} disabled={saving || exiting} onClick={dismiss} />
        <div className="flex flex-col gap-2.5 p-3.5">
          <div className="flex items-center gap-2">
            <ArrowLeftRight className="size-4 shrink-0" aria-hidden="true" />
            <h3 id="automatic-account-switching-heading" className="text-sm font-semibold">
              {t('accounts.automaticSwitch.title', 'Switch accounts automatically')}
            </h3>
          </div>
          <p className="text-sm text-muted-foreground">
            {t(
              'featureTips.automaticAccountSwitching.body',
              "When an agent's account runs out of usage, Orca will switch to your next saved account."
            )}
          </p>
          <Button
            className="mt-0.5 w-full"
            disabled={saving || exiting}
            onClick={() => void handleEnable()}
          >
            {saving ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                {t('auto.components.feature.tips.FeatureTipActions.turningOn', 'Turning on...')}
              </>
            ) : (
              t('featureTips.automaticAccountSwitching.enable', 'Enable')
            )}
          </Button>
        </div>
      </Card>
    </div>
  )
}
