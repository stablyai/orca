// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ListenPortStatus } from '../../../../../../shared/remote-runtime/pairing/listen-port'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { useAppStore } from '@/store'
import { ListenPortField } from './ListenPortField'

const initialState = useAppStore.getState()
const setSettings = vi.fn<(updates: Partial<GlobalSettings>) => Promise<GlobalSettings>>()
let status: ListenPortStatus
let devicesChanged: () => void

function settingsWith(listenPort: number | null): GlobalSettings {
  return { ...getDefaultSettings('/home/example'), listenPort }
}

beforeEach(() => {
  status = {
    pinnedPort: null,
    defaultPort: 6768,
    boundPort: 6768,
    pinnedPortUnavailable: false
  }
  setSettings.mockReset()
  vi.stubGlobal('api', {
    settings: { set: setSettings },
    mobile: {
      getListenPortStatus: async () => status,
      onDevicesChanged: (callback: () => void) => {
        devicesChanged = callback
        return () => {}
      }
    }
  })
  useAppStore.setState({ settings: settingsWith(null) })
})

afterEach(() => {
  cleanup()
  useAppStore.setState(initialState, true)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('names the new port after pairing moves the listener', async () => {
  render(<ListenPortField />)
  await screen.findByLabelText('Listening port')
  expect(screen.queryByText(/Orca is listening on port/)).toBeNull()

  status = { ...status, boundPort: 6770 }
  await act(async () => devicesChanged())

  expect(await screen.findByText('Orca is listening on port 6770, not 6768.')).toBeTruthy()
})

it('keeps an edit back to the saved value made while the first write is pending', async () => {
  const pending: (() => void)[] = []
  setSettings.mockImplementation(
    ({ listenPort }) =>
      new Promise((resolve) => pending.push(() => resolve(settingsWith(listenPort ?? null))))
  )
  render(<ListenPortField />)
  const input = await screen.findByLabelText('Listening port')

  for (const value of ['17768', '']) {
    fireEvent.change(input, { target: { value } })
    fireEvent.keyDown(input, { key: 'Enter' })
  }
  await act(async () => pending.forEach((settle) => settle()))

  expect(useAppStore.getState().settings?.listenPort).toBeNull()
})

it('keeps the edit and says so when it could not be saved', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  setSettings.mockRejectedValue(new Error('disk full'))
  render(<ListenPortField />)
  const input = await screen.findByLabelText<HTMLInputElement>('Listening port')

  fireEvent.change(input, { target: { value: '17768' } })
  await act(async () => fireEvent.keyDown(input, { key: 'Enter' }))

  expect(screen.getByRole('alert').textContent).toBe('Could not save. Try again.')
  expect(input.value).toBe('17768')
})
