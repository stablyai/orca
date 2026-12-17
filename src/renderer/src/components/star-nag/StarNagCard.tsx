import { Suspense, useEffect, useState } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { selectProactiveSurfaceBusy } from '@/store/onboarding/onboarding-settled-gate'
import type { StarNagMode } from './StarNagCardBody'

const TOPO_REPO_URL = 'https://github.com/brandonhsz/Topoductor'

const LazyStarNagCardBody = lazyWithRetry(
  () => import('./StarNagCardBody').then((module) => ({ default: module.StarNagCardBody })),
  { reloadKey: 'star-nag-card-body' }
)

const openTopoRepoUrl = (): Promise<void> => window.api.shell.openUrl(TOPO_REPO_URL)

/** Main owns visibility thresholds and GitHub checks. Keep the card until explicit action; nonterminal exits persist a cooldown. */
export function StarNagCard(): React.JSX.Element | null {
  const [visible, setVisible] = useState(false)
  const [busy, setBusy] = useState(false)
  const [mode, setMode] = useState<StarNagMode>('gh')

  useEffect(() => {
    const unsubscribeShow = window.api.starNag.onShow((payload) => {
      setMode(payload?.mode === 'web' ? 'web' : 'gh')
      setVisible(true)
    })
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
  if (!visible || (blocked && !busy)) {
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
        openRepoUrl={openTopoRepoUrl}
      />
    </Suspense>
  )
}
