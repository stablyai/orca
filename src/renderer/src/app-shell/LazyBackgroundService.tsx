import { Suspense } from 'react'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'

const renderNoFallback = (): null => null

/** Isolate a headless lazy service so a spent chunk-load failure never takes down the app root. */
export function LazyBackgroundService({
  boundaryId,
  resetKey,
  children
}: {
  boundaryId: string
  resetKey?: string | number | boolean | null
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <RecoverableRenderErrorBoundary
      boundaryId={boundaryId}
      surface="app-root"
      resetKey={resetKey}
      fallback={renderNoFallback}
    >
      <Suspense fallback={null}>{children}</Suspense>
    </RecoverableRenderErrorBoundary>
  )
}
