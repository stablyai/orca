import React from 'react'
import { WslBridgeCardsSlot } from './WslBridgeCardsSlot'
import { WslDriveRuntimeAskSlot } from '../wsl-drive-project/WslDriveRuntimeAskSlot'

/** Every WSL sidebar ask; wsl-sidebar-ask-order.ts lets one show at a time. */
export function WslSidebarAskSlot(): React.JSX.Element {
  return (
    <>
      <WslBridgeCardsSlot />
      <WslDriveRuntimeAskSlot />
    </>
  )
}
