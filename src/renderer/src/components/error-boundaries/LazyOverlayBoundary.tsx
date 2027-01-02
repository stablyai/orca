import { RecoverableRenderErrorBoundary } from './RecoverableRenderErrorBoundary'

const renderNothing = (): null => null

/** Closes an on-demand menu or dialog that failed, so opening it again retries just that surface. */
export function LazyOverlayBoundary({
  boundaryId,
  openKey,
  onFail,
  children
}: {
  boundaryId: string
  /** Changes with every opening, which clears the last failure. */
  openKey: boolean | object | null
  onFail: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <RecoverableRenderErrorBoundary
      boundaryId={boundaryId}
      surface="overlay"
      resetKey={openKey}
      onError={onFail}
      fallback={renderNothing}
    >
      {children}
    </RecoverableRenderErrorBoundary>
  )
}
