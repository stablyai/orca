// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { MOTION_PRESET_SELECTION_NONE } from '#shared/motion/motion-settings-types'
import { usePluginMotionPresetStore } from '@/store/plugins/appearance/plugin-motion-presets'
import { PluginMotionPresetSetting } from './PluginMotionPresetSetting'

afterEach(() => {
  cleanup()
  usePluginMotionPresetStore.setState({ entries: [], loaded: false })
})

function unavailableSettings(): GlobalSettings {
  return {
    ...getDefaultSettings('/home/fixture'),
    motionPresetByTarget: { 'rightSidebar.activityBar': 'plugin:local.removed/magnetic-slide' }
  }
}

it('clears an unavailable selection with the official default, sending only that target', () => {
  usePluginMotionPresetStore.setState({ entries: [], loaded: true })
  let resolveWrite: (() => void) | undefined
  const updateSettings = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        resolveWrite = resolve
      })
  )
  render(
    <PluginMotionPresetSetting
      settings={unavailableSettings()}
      updateSettings={updateSettings}
      forceVisible
    />
  )
  const trigger = screen.getByRole('combobox', { name: 'Right sidebar activity bar' })
  fireEvent.click(trigger)
  fireEvent.click(screen.getByRole('option', { name: /Official Orca/ }))
  expect(updateSettings).toHaveBeenCalledWith({
    motionPresetByTarget: {
      'rightSidebar.activityBar': MOTION_PRESET_SELECTION_NONE
    }
  })
  expect(trigger.hasAttribute('disabled')).toBe(true)
  resolveWrite?.()
  return waitFor(() => expect(trigger.hasAttribute('disabled')).toBe(false))
})
