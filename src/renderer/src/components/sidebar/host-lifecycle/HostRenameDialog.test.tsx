// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { createGlobalSettingsFixture } from '../../../../../shared/settings/global-settings-test-fixture'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store/index'
import { HostRenameDialog } from './HostRenameDialog'

const hostId = toRuntimeExecutionHostId('env-1')

const environment: PublicKnownRuntimeEnvironment = {
  id: 'env-1',
  name: 'builder',
  createdAt: 0,
  updatedAt: 0,
  lastUsedAt: null,
  runtimeId: null,
  endpoints: [{ id: 'ep-1', kind: 'websocket', label: 'Primary', endpoint: 'ws://127.0.0.1:1' }],
  preferredEndpointId: 'ep-1'
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('HostRenameDialog persistence failures', () => {
  it('keeps the dialog and draft open on rejected save, allows retry to persist, and leaves the saved name untouched on rejected reset', async () => {
    const initialSettings = createGlobalSettingsFixture({ hostSettingOverrides: {} })
    const firstWriteGate = Promise.withResolvers<GlobalSettings>()
    const setSettings = vi.fn((updates: Partial<GlobalSettings>): Promise<GlobalSettings> =>
      Promise.resolve({
        ...(useAppStore.getState().settings ?? initialSettings),
        ...updates
      })
    )
    setSettings.mockImplementationOnce(() => firstWriteGate.promise)
    vi.stubGlobal('api', { settings: { set: setSettings } })

    const errorToast = vi.spyOn(toast, 'error').mockImplementation(() => '')
    const onOpenChange = vi.fn()

    useAppStore.setState({
      settings: initialSettings,
      runtimeEnvironments: [environment],
      sshTargetLabels: new Map()
    })

    render(
      <TooltipProvider>
        <HostRenameDialog open onOpenChange={onOpenChange} hostId={hostId} derivedLabel="builder" />
      </TooltipProvider>
    )

    const input = screen.getByLabelText('Display name')
    const saveButton = screen.getByRole('button', { name: 'Save' })
    fireEvent.change(input, { target: { value: 'Build Box' } })
    fireEvent.click(saveButton)

    await waitFor(() => expect(setSettings).toHaveBeenCalledTimes(1))
    expect(saveButton.hasAttribute('disabled')).toBe(true)
    // Saving guard blocks duplicate submissions while the write is in flight.
    fireEvent.click(saveButton)
    expect(setSettings).toHaveBeenCalledTimes(1)

    firstWriteGate.reject(new Error("Error invoking remote method 'settings:set': Error"))

    await waitFor(() => expect(errorToast).toHaveBeenCalledWith('Failed to save display name'))
    await waitFor(() => expect(saveButton.hasAttribute('disabled')).toBe(false))
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.getByDisplayValue('Build Box')).toBeTruthy()
    expect(useAppStore.getState().settings?.hostSettingOverrides?.[hostId]?.displayLabel).toBe(
      undefined
    )

    // Retry succeeds: dialog closes and the real settings store persists the label.
    fireEvent.click(saveButton)
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(setSettings).toHaveBeenCalledTimes(2)
    expect(useAppStore.getState().settings?.hostSettingOverrides?.[hostId]?.displayLabel).toBe(
      'Build Box'
    )

    // Reopen with the saved name; a rejected Reset keeps the dialog open and preserves the saved name.
    cleanup()
    onOpenChange.mockClear()
    errorToast.mockClear()
    setSettings.mockRejectedValueOnce(new Error('Disk full'))

    render(
      <TooltipProvider>
        <HostRenameDialog open onOpenChange={onOpenChange} hostId={hostId} derivedLabel="builder" />
      </TooltipProvider>
    )

    const resetButton = screen.getByRole('button', { name: 'Reset Build Box to default' })
    fireEvent.click(resetButton)

    await waitFor(() => expect(errorToast).toHaveBeenCalledWith('Disk full'))
    await waitFor(() => expect(resetButton.hasAttribute('disabled')).toBe(false))
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(useAppStore.getState().settings?.hostSettingOverrides?.[hostId]?.displayLabel).toBe(
      'Build Box'
    )
  })
})
