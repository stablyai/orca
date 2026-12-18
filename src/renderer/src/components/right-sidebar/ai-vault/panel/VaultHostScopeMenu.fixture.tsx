import { useState } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import {
  ALL_EXECUTION_HOSTS_SCOPE,
  getLocalExecutionHostLabel,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostScope
} from '../../../../../../shared/execution-host/execution-host'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type { AiVaultHostScopeOption } from '../scope/ai-vault-host-scope'
import { VaultHostScopeMenu } from './AiVaultPanelControls'

const PRIMARY_OPTIONS: readonly AiVaultHostScopeOption[] = [
  { id: LOCAL_EXECUTION_HOST_ID, label: getLocalExecutionHostLabel() },
  { id: 'runtime:devbox', label: 'devbox' },
  { id: ALL_EXECUTION_HOSTS_SCOPE, label: 'All hosts' }
]

const OTHER_OPTIONS: readonly AiVaultHostScopeOption[] = [
  { id: 'runtime:archive-vm', label: 'archive-vm' },
  { id: 'runtime:gpu-rig', label: 'gpu-rig' },
  { id: 'runtime:staging-eu', label: 'staging-eu' }
]

const settle = (ms = 250): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function VaultHostScopeMenuScene(): React.JSX.Element {
  const [scope, setScope] = useState<ExecutionHostScope>(LOCAL_EXECUTION_HOST_ID)
  return (
    <div className="flex h-[240px] w-[420px] items-start justify-start bg-sidebar p-3">
      <VaultHostScopeMenu
        executionHostScope={scope}
        hostOptions={PRIMARY_OPTIONS}
        otherHostOptions={OTHER_OPTIONS}
        onExecutionHostScopeChange={setScope}
      />
    </div>
  )
}

export const otherHostsSubmenu = defineFixture({
  width: 452,
  store: {
    settings: {
      ...getDefaultSettings('/Users/preview'),
      uiLanguage: 'en'
    }
  },
  render: () => <VaultHostScopeMenuScene />,
  interact: async (frame) => {
    frame
      .querySelector('button')
      ?.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
      )
    await settle()
    const subTrigger = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
      (item) => item.textContent?.trim() === 'Other configured hosts'
    )
    subTrigger?.focus()
    subTrigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    await settle()
  }
})
