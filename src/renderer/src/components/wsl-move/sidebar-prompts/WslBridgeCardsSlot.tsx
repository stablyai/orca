import React, { Suspense } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import {
  useWslHostServerFilesMissing,
  wslHostsAvailable
} from '../../../runtime/hosts/wsl/use-wsl-hosts-enabled'
import { wslBridgeCardsMount } from './wsl-bridge-removal-notice-eligibility'

const WslBridgeCards = lazy(() => import('./WslBridgeCards'))

/** Loads the bridge move prompt and removal notices on Windows only, with the switch on or off. */
export function WslBridgeCardsSlot(): React.JSX.Element | null {
  const serverFilesMissing = useWslHostServerFilesMissing()
  if (!wslBridgeCardsMount({ hostsAvailable: wslHostsAvailable(), serverFilesMissing })) {
    return null
  }
  return (
    <Suspense fallback={null}>
      <WslBridgeCards />
    </Suspense>
  )
}
