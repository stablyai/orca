import { Suspense } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useUnifiedIntroShowing } from '../unified-intro/launcher-intro'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'

const SetupScriptPromptCard = lazyWithRetry(() => import('./SetupScriptPromptCard'), {
  reloadKey: 'setup-script-prompt-card'
})

const renderNoFallback = (): null => null

/** The card stays empty until its async repo inspection lands, so loading its chunk then adds no flash. */
export function LazySetupScriptPromptCard(): React.JSX.Element | null {
  // It would cover the list the Unified sidebar intro is showing.
  const introShowing = useUnifiedIntroShowing()
  if (introShowing) {
    return null
  }
  return (
    <RecoverableRenderErrorBoundary
      boundaryId="sidebar.setup-script-prompt"
      surface="sidebar"
      fallback={renderNoFallback}
    >
      <Suspense fallback={null}>
        <SetupScriptPromptCard />
      </Suspense>
    </RecoverableRenderErrorBoundary>
  )
}
