// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ALL_EXECUTION_HOSTS_SCOPE,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../../shared/execution-host/execution-host'
import type { AiVaultHostScopeOption } from '../scope/ai-vault-host-scope'
import { VaultHostScopeMenu } from './AiVaultPanelControls'

afterEach(cleanup)

const PRIMARY_OPTIONS: readonly AiVaultHostScopeOption[] = [
  { id: LOCAL_EXECUTION_HOST_ID, label: 'Local Mac' },
  { id: 'runtime:devbox', label: 'devbox' },
  { id: ALL_EXECUTION_HOSTS_SCOPE, label: 'All hosts' }
]

const OTHER_OPTIONS: readonly AiVaultHostScopeOption[] = [
  { id: 'runtime:backup-box', label: 'backup-box' },
  { id: 'runtime:staging-vm', label: 'staging-vm' }
]

function openHostMenu(): void {
  const trigger = screen.getByRole('button', { name: /Session History host:/ })
  fireEvent.pointerDown(trigger, { button: 0, pointerType: 'mouse', ctrlKey: false })
}

describe('VaultHostScopeMenu', () => {
  it('renders folded hosts inside "Other configured hosts" and selects one when clicked', async () => {
    const onExecutionHostScopeChange = vi.fn()
    render(
      <VaultHostScopeMenu
        executionHostScope={LOCAL_EXECUTION_HOST_ID}
        hostOptions={PRIMARY_OPTIONS}
        otherHostOptions={OTHER_OPTIONS}
        onExecutionHostScopeChange={onExecutionHostScopeChange}
      />
    )

    openHostMenu()

    expect(await screen.findByRole('menuitemradio', { name: 'devbox' })).toBeTruthy()
    expect(screen.queryByRole('menuitemradio', { name: 'backup-box' })).toBeNull()

    const subTrigger = screen.getByRole('menuitem', { name: 'Other configured hosts' })
    subTrigger.focus()
    fireEvent.keyDown(subTrigger, { key: 'ArrowRight' })

    const foldedItem = await screen.findByRole('menuitemradio', { name: 'backup-box' })
    expect(screen.getByRole('menuitemradio', { name: 'staging-vm' })).toBeTruthy()
    fireEvent.click(foldedItem)

    expect(onExecutionHostScopeChange).toHaveBeenCalledWith('runtime:backup-box')
  })

  it('omits "Other configured hosts" when there are no folded hosts', async () => {
    render(
      <VaultHostScopeMenu
        executionHostScope={LOCAL_EXECUTION_HOST_ID}
        hostOptions={PRIMARY_OPTIONS}
        otherHostOptions={[]}
        onExecutionHostScopeChange={vi.fn()}
      />
    )

    openHostMenu()

    expect(await screen.findByRole('menuitemradio', { name: 'devbox' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: 'Other configured hosts' })).toBeNull()
  })
})
