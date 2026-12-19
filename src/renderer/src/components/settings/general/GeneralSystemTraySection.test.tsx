// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { useAppStore } from '@/store/index'
import { GeneralSystemTraySection } from './GeneralSystemTraySection'

describe('GeneralSystemTraySection', () => {
  afterEach(() => {
    useAppStore.setState({ settingsSearchQuery: '' })
    cleanup()
  })

  it('renders Minimize to tray on close under Window when supported and toggles setting', () => {
    useAppStore.setState({ settingsSearchQuery: '' })
    const updateSettings = vi.fn()
    const baseSettings = {
      ...getDefaultSettings('/tmp'),
      minimizeToTrayOnClose: false
    }

    const { rerender } = render(
      <GeneralSystemTraySection
        settings={baseSettings}
        updateSettings={updateSettings}
        supportsSystemTray
      />
    )

    expect(screen.getByText('Window')).toBeTruthy()
    expect(screen.getByText('Minimize to tray on close')).toBeTruthy()

    const toggle = screen.getByRole('switch', { name: 'Minimize to tray on close' })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(toggle)
    expect(updateSettings).toHaveBeenCalledWith({ minimizeToTrayOnClose: true })

    rerender(
      <GeneralSystemTraySection
        settings={{ ...baseSettings, minimizeToTrayOnClose: true }}
        updateSettings={updateSettings}
        supportsSystemTray
      />
    )
    const enabledToggle = screen.getByRole('switch', { name: 'Minimize to tray on close' })
    expect(enabledToggle.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(enabledToggle)
    expect(updateSettings).toHaveBeenLastCalledWith({ minimizeToTrayOnClose: false })
  })

  it('renders nothing when system tray is not supported', () => {
    useAppStore.setState({ settingsSearchQuery: '' })
    const { container } = render(
      <GeneralSystemTraySection
        settings={getDefaultSettings('/tmp')}
        updateSettings={() => {}}
        supportsSystemTray={false}
      />
    )

    expect(container.innerHTML).toBe('')
  })

  it('filters visibility based on settingsSearchQuery', () => {
    useAppStore.setState({ settingsSearchQuery: 'tray' })
    const { container, rerender } = render(
      <GeneralSystemTraySection
        settings={getDefaultSettings('/tmp')}
        updateSettings={() => {}}
        supportsSystemTray
      />
    )
    expect(screen.getByText('Minimize to tray on close')).toBeTruthy()

    useAppStore.setState({ settingsSearchQuery: 'zzzz-unrelated-query' })
    rerender(
      <GeneralSystemTraySection
        settings={getDefaultSettings('/tmp')}
        updateSettings={() => {}}
        supportsSystemTray
      />
    )
    expect(container.innerHTML).toBe('')
  })
})
