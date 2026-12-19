import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { useAppStoreFields, useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { TRAILING_ACTIONS_CLASS_NAMES } from '@/components/ui/sonner'
import {
  selectOnboardingSettled,
  selectProactiveSurfaceBusy
} from '@/store/onboarding/onboarding-settled-gate'
import { whenAgentTerminalAppears } from '../agent-presence/agent-terminal-presence'

const OFFER_TOAST_ID = 'claude-theme-sync-offer'

// Why wait for settled and idle: new users should meet this after onboarding, not stacked on a tour.
function isOfferDue(
  state: Pick<AppState, 'settings' | 'persistedUIReady' | 'onboardingSettled'>
): boolean {
  return state.settings?.claudeCodeThemeSyncOffer === 'pending' && selectOnboardingSettled(state)
}

function showClaudeThemeSyncOffer(): void {
  const { updateSettings, updateSettingsOrThrow } = useAppStore.getState()
  // Why settle before showing: shown means answered, so a dismiss, quit or reload never asks again.
  void updateSettings({ claudeCodeThemeSyncOffer: 'settled' })
  toast(
    translate('terminal.claudeThemeSyncOffer.title', 'Match Claude Code to your Quibo theme?'),
    {
      // Why a stable id: a late settings sync can't stack a second offer.
      id: OFFER_TOAST_ID,
      description: translate(
        'terminal.claudeThemeSyncOffer.description',
        'Claude Code on this computer would use your terminal colors and follow theme changes, including outside Quibo. You can change this in Settings.'
      ),
      duration: Infinity,
      classNames: TRAILING_ACTIONS_CLASS_NAMES,
      action: {
        label: translate('terminal.claudeThemeSyncOffer.accept', 'Match theme'),
        onClick: () => {
          // Why confirm only after the write: a failed save must not claim the sync is on.
          updateSettingsOrThrow({ claudeCodeThemeSync: true }).then(
            () =>
              toast.success(
                translate('terminal.claudeThemeSyncOffer.accepted', 'Claude Code theme sync is on'),
                {
                  description: translate(
                    'terminal.claudeThemeSyncOffer.acceptedDescription',
                    'New Claude Code sessions on this computer use your Quibo theme.'
                  )
                }
              ),
            () =>
              toast.error(
                translate(
                  'terminal.claudeThemeSyncOffer.failed',
                  'Could not turn on Claude Code theme sync'
                ),
                {
                  description: translate(
                    'terminal.claudeThemeSyncOffer.failedDescription',
                    'Turn it on in Settings.'
                  )
                }
              )
          )
        }
      },
      cancel: {
        label: translate('terminal.claudeThemeSyncOffer.decline', 'No thanks'),
        onClick: () => {}
      }
    }
  )
}

/** Offers theme sync once, when Claude Code runs in an Orca terminal after onboarding settles. */
export function useClaudeThemeSyncOffer(): void {
  const due = useAppStoreFields(['settings', 'persistedUIReady', 'onboardingSettled'], isOfferDue)
  const [deferred, setDeferred] = useState(false)
  const blocked = useAppStoreFieldsWhen(
    deferred,
    ['activeContextualTourId', 'activeModal', 'contextualToursOnboardingVisible'],
    selectProactiveSurfaceBusy,
    false
  )
  const triggeredRef = useRef(false)

  useEffect(() => {
    // Why: a paired web client's Claude runs on the host, whose settings this window does not own.
    if (!due || blocked || triggeredRef.current || isPairedWebClientWindow()) {
      return
    }
    if (deferred) {
      setDeferred(false)
    }
    return whenAgentTerminalAppears('claude', () => {
      if (triggeredRef.current) {
        return
      }
      if (selectProactiveSurfaceBusy(useAppStore.getState())) {
        setDeferred(true)
        return
      }
      triggeredRef.current = true
      showClaudeThemeSyncOffer()
    })
  }, [due, blocked, deferred])
}
