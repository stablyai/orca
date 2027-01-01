import React, { Suspense } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { wslHostsAvailable } from '../../../runtime/hosts/wsl/use-wsl-hosts-enabled'
import { WslBridgeCardsSlot } from './WslBridgeCardsSlot'
import { WslDriveRuntimeAskSlot } from '../../wsl-drive-project/WslDriveRuntimeAskSlot'

const WslMoveKeptEdits = lazy(() => import('../after-move/WslMoveKeptEdits'))

/** Every WSL sidebar ask; wsl-sidebar-ask-order.ts lets one show at a time. */
export function WslSidebarAskSlot(): React.JSX.Element {
  return (
    <>
      {wslHostsAvailable() ? (
        <Suspense fallback={null}>
          <WslMoveKeptEdits />
        </Suspense>
      ) : null}
      <WslBridgeCardsSlot />
      <WslDriveRuntimeAskSlot />
    </>
  )
}
