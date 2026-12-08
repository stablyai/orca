import React, { Suspense } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import {
  useWslHostsAcceptNewWork,
  useWslHostServerFilesMissing
} from '../../runtime/hosts/wsl/use-wsl-hosts-enabled'

const WslBridgeMovePrompts = lazy(() => import('./WslBridgeMovePrompts'))

/** Loads the bridge move prompt only where WSL hosts take new work; elsewhere (Mac, Linux, switch off) nothing. */
export function WslBridgeMovePromptSlot(): React.JSX.Element | null {
  const acceptsNewWork = useWslHostsAcceptNewWork()
  const serverFilesMissing = useWslHostServerFilesMissing()
  if (!acceptsNewWork || serverFilesMissing) {
    return null
  }
  return (
    <Suspense fallback={null}>
      <WslBridgeMovePrompts />
    </Suspense>
  )
}
