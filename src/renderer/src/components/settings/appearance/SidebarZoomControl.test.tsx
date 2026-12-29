// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { getDefaultUIState } from '#shared/orca-profiles/constants'
import { SidebarZoomControl } from './SidebarZoomControl'

const ui = {
  set: vi.fn().mockResolvedValue(undefined),
  getZoomLevel: () => 0,
  setZoomLevel: vi.fn(),
  onTerminalZoom: vi.fn()
}
Object.assign(window, { api: { ui } })

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('starts a profile saved before the setting at its UI zoom and changes only the sidebar', () => {
  useAppStore.getState().hydratePersistedUI({ ...getDefaultUIState(), uiZoomLevel: 1 })
  render(<SidebarZoomControl />)
  expect(screen.getByText('120%')).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: 'Reset' }))

  expect(ui.set).toHaveBeenCalledWith({ sidebarZoomLevel: 0 })
  expect(ui.setZoomLevel).not.toHaveBeenCalled()
  expect(useAppStore.getState()).toMatchObject({ uiZoomLevel: 1, sidebarZoomLevel: 0 })
})

it('restores a saved sidebar zoom apart from UI zoom', () => {
  const saved = { ...getDefaultUIState(), uiZoomLevel: 1, sidebarZoomLevel: -1 }
  useAppStore.getState().hydratePersistedUI(saved)
  render(<SidebarZoomControl />)
  expect(screen.getByText('83%')).toBeTruthy()
})
