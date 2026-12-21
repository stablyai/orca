// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { keepAppRail } from './app-rail-intro-actions'

it('applies a rail edit made while Keep is saving on top of the kept settings', async () => {
  let finishKeep = (): void => {}
  const save = (updates: Partial<GlobalSettings>): void =>
    useAppStore.setState((s) => ({ settings: { ...s.settings!, ...updates } }))
  useAppStore.setState({
    settings: {
      ...getDefaultSettings('/fixture-home'),
      experimentalAppRail: false,
      experimentalActivityCenter: false,
      appRailAutoHide: false
    },
    appRailIntroStage: 'intro',
    updateSettingsOrThrow: (updates) =>
      new Promise((resolve) => {
        finishKeep = () => resolve(save(updates))
      }),
    updateSettings: async (updates) => save(updates)
  })
  useAppStore.getState().setAppRailIntroStage('preview')
  const keep = keepAppRail()
  await vi.waitFor(() => expect(useAppStore.getState().appRailPreview?.saving).toBe(true))
  useAppStore.getState().updateAppRailPreferences({ appRailAutoHide: true })
  finishKeep()
  await keep
  expect(useAppStore.getState().appRailPreview).toBeNull()
  expect(useAppStore.getState().settings?.experimentalAppRail).toBe(true)
  expect(useAppStore.getState().settings?.appRailAutoHide).toBe(true)
})
