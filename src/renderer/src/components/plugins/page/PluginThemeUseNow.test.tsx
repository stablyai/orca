// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { PluginMotionPresetRegistration } from '#shared/plugins/artifacts/plugin-motion-preset-artifact'
import { useAppStore } from '@/store'
import { usePluginMotionPresetStore } from '@/store/plugins/appearance/plugin-motion-presets'
import { PluginThemeUseNow } from './PluginThemeUseNow'

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
  usePluginMotionPresetStore.setState({ entries: [], loaded: false })
})

const preset: PluginMotionPresetRegistration = {
  id: 'plugin:samples.demo/float',
  pluginKey: 'samples.demo',
  pluginName: 'Sample',
  label: 'Float',
  revision: 'fixture',
  targets: ['rightSidebar.activityBar'],
  events: { switch: { kind: 'fade', durationMs: 320, easing: 'out-cubic' } }
}

it('sends only the target it changes and blocks a second click while the write is pending', async () => {
  let resolveWrite: (() => void) | undefined
  const updateSettingsOrThrow = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        resolveWrite = resolve
      })
  )
  useAppStore.setState({
    settings: {
      ...getDefaultSettings('/home/fixture'),
      motionPresetByTarget: {
        'chat.rightSidebarSegments': 'plugin:samples.demo/other'
      }
    },
    updateSettingsOrThrow
  })
  usePluginMotionPresetStore.setState({ entries: [preset], loaded: true })
  render(<PluginThemeUseNow pluginKey="samples.demo" />)

  const button = screen.getByRole('button', { name: /Float/ })
  fireEvent.click(button)
  fireEvent.click(button)

  expect(updateSettingsOrThrow).toHaveBeenCalledTimes(1)
  expect(updateSettingsOrThrow).toHaveBeenCalledWith({
    motionPresetByTarget: { 'rightSidebar.activityBar': preset.id }
  })
  expect(button.hasAttribute('disabled')).toBe(true)
  resolveWrite?.()
  await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false))
})
