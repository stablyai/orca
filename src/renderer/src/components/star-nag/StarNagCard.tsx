import { Suspense, useEffect, useEffectEvent, useState } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { selectProactiveSurfaceBusy } from '@/store/onboarding/onboarding-settled-gate'
import { useCornerCardTurn } from '@/lib/notifications/corner-card-turns'
import type { StarNagMode } from './StarNagCardBody'

const ORCA_REPO_URL = 'https://github.com/stablyai/orca'

const LazyStarNagCardBody = lazyWithRetry(
  () => import('./StarNagCardBody').then((module) => ({ default: module.StarNagCardBody })),
  { reloadKey: 'star-nag-card-body' }
)

const openOrcaRepoUrl = (): Promise<void> => window.api.shell.openUrl(ORCA_REPO_URL)

/** The reminder service owns visibility thresholds and GitHub checks. Keep the card until explicit action; nonterminal exits persist a cooldown. */
export function StarNagCard(): React.JSX.Element | null {
  const [visible, setVisible] = useState(false)
  const [busy, setBusy] = useState(false)
  const [mode, setMode] = useState<StarNagMode>('gh')

  const show = useEffectEvent((payload?: { mode?: StarNagMode }) => {
    if (!visible) {
      setMode(payload?.mode === 'web' ? 'web' : 'gh')
      setVisible(true)
    }
  })

  useEffect(() => {
    const unsubscribeShow = window.api.starNag.onShow(show)
    const unsubscribeHide = window.api.starNag.onHide(() => {
      setBusy(false)
      setVisible(false)
    })
    return () => {
      unsubscribeShow()
      unsubscribeHide()
    }
  }, [])

  // Threshold prompts can arrive independently of the agent completion observer.
  const blocked = useAppStoreFieldsWhen(
    visible,
    ['activeContextualTourId', 'activeModal', 'contextualToursOnboardingVisible'],
    selectProactiveSurfaceBusy,
    false
  )
  const hasTurn = useCornerCardTurn('star-nag', visible && (!blocked || busy))
  useEffect(() => {
    if (hasTurn) {
      void window.api.starNag.displayed().catch(console.error)
    }
  }, [hasTurn])
  // A star in progress finishes where it started.
  if (!hasTurn && !busy) {
    return null
  }

  return (
    <Suspense fallback={null}>
      <LazyStarNagCardBody
        mode={mode}
        busy={busy}
        onSetMode={setMode}
        onSetBusy={setBusy}
        onSetVisible={setVisible}
        openRepoUrl={openOrcaRepoUrl}
      />
    </Suspense>
  )
}
