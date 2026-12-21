// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { createGlobalSettingsFixture } from '../../../../../shared/settings/global-settings-test-fixture'
import { useAppStore } from '@/store/index'

const removeWslHostMock = vi.hoisted(() => vi.fn(async () => {}))

vi.mock('./wsl-host-removal', () => ({
  removeWslHost: removeWslHostMock
}))

import { HostRemoveDialog } from './HostRemoveDialogSurface'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  removeWslHostMock.mockClear()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('HostRemoveDialogSurface WSL display-label cleanup', () => {
  it('awaits throwing display-label cleanup and surfaces persistence failure separately from removal', async () => {
    const hostId = toRuntimeExecutionHostId('wsl:ubuntu')
    const writeGate = Promise.withResolvers<void>()
    const updateSettingsOrThrow = vi.fn(async () => {
      await writeGate.promise
      throw new Error('Disk full')
    })
    const updateSettings = vi.fn(async () => {})
    const onOpenChange = vi.fn()
    const errorToast = vi.spyOn(toast, 'error').mockImplementation(() => '')
    const successToast = vi.spyOn(toast, 'success').mockImplementation(() => '')

    useAppStore.setState({
      settings: createGlobalSettingsFixture({
        hostSettingOverrides: { [hostId]: { displayLabel: 'Ubuntu Dev' } }
      }),
      updateSettingsOrThrow,
      updateSettings
    })

    render(
      <HostRemoveDialog
        open
        onOpenChange={onOpenChange}
        hostId={hostId}
        label="Ubuntu Dev"
        target={{ kind: 'wsl', environmentId: 'wsl:ubuntu' }}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Remove host' }))

    await waitFor(() => expect(updateSettingsOrThrow).toHaveBeenCalledTimes(1))
    expect(removeWslHostMock).toHaveBeenCalledWith('wsl:ubuntu')
    expect(updateSettings).not.toHaveBeenCalled()
    // Dialog stays open until the awaited cleanup write settles.
    expect(onOpenChange).not.toHaveBeenCalled()

    writeGate.resolve()
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(errorToast).toHaveBeenCalledWith(expect.stringContaining('Ubuntu Dev'))
    expect(errorToast).toHaveBeenCalledWith(expect.stringContaining('Disk full'))
    expect(successToast).toHaveBeenCalledTimes(1)
  })
})
