import React from 'react'
import { WslBridgeMovePromptSlot } from './WslBridgeMovePromptSlot'
import { WslDriveRuntimeAskSlot } from '../wsl-drive-project/WslDriveRuntimeAskSlot'

/** Every WSL sidebar ask; wsl-sidebar-ask-order.ts lets one show at a time. */
export function WslSidebarAskSlot(): React.JSX.Element {
  return (
    <>
      <WslBridgeMovePromptSlot />
      <WslDriveRuntimeAskSlot />
    </>
  )
}
