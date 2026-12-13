// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { createGlobalSettingsFixture } from '../../../../../shared/settings/global-settings-test-fixture'
import { AgentCliUpdateCheckSetting } from './AgentsPane'

const initial = useAppStore.getState()
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  useAppStore.setState(initial, true)
})
function show() {
  const save = vi.fn(async () => {})
  useAppStore.setState({ updateSettingsOrThrow: save })
  render(<AgentCliUpdateCheckSetting settings={createGlobalSettingsFixture({})} />)
  return save
}
it('defaults to reminders and saves the compatible mode pair', async () => {
  const save = show()
  expect(screen.getByRole('radio', { name: 'Update reminder', checked: true })).toBeTruthy()
  fireEvent.click(screen.getByRole('radio', { name: 'Auto-update' }))
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith({
      agentCliUpdateMode: 'auto',
      checkAgentCliUpdates: true,
      agentCliAutoUpdateScope: 'connected'
    })
  )
  fireEvent.click(screen.getByRole('radio', { name: 'Off' }))
  expect(save).toHaveBeenCalledWith({ agentCliUpdateMode: 'off', checkAgentCliUpdates: false })
})
it('only writes the legacy switch on paired web', () => {
  vi.stubGlobal('__ORCA_WEB_CLIENT__', true)
  const save = show()
  expect(screen.queryByRole('radio', { name: 'Auto-update' })).toBeNull()
  fireEvent.click(screen.getByRole('radio', { name: 'Off' }))
  expect(save).toHaveBeenCalledWith({ checkAgentCliUpdates: false })
})
it('explains a team lock on automatic updates', () => {
  useAppStore.setState({
    orcaProfileAuthStatus: {
      activeProfileId: 'a',
      configured: true,
      persistence: 'memory-only',
      state: 'connected' as const,
      cloud: { cloudProfileId: 'a', userId: 'a', email: 'person@example.com', linkedAt: 0 },
      capabilities: {
        refreshedAt: 0,
        flags: { team_settings: true },
        teamPolicy: { orgIds: ['a'], updateDelayDays: 2 }
      }
    }
  })
  show()
  expect(screen.getByText('Your team manages updates')).toBeTruthy()
  expect(screen.getByRole('radio', { name: 'Auto-update' }).getAttribute('aria-disabled')).toBe(
    'true'
  )
})

it('keeps existing auto consent local until explicitly extended and offers notice control', async () => {
  const save = vi.fn(async () => {})
  useAppStore.setState({ updateSettingsOrThrow: save })
  render(
    <AgentCliUpdateCheckSetting
      settings={createGlobalSettingsFixture({ agentCliUpdateMode: 'auto' })}
    />
  )
  fireEvent.click(screen.getByRole('radio', { name: 'Auto-update', checked: true }))
  expect(save).not.toHaveBeenCalled()
  expect(screen.getByText('Only on this computer')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Include connected machines' }))
  await waitFor(() => expect(save).toHaveBeenCalledWith({ agentCliAutoUpdateScope: 'connected' }))
  fireEvent.click(screen.getByRole('switch', { name: 'Show auto-update notices', checked: true }))
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith({ agentCliAutoUpdateNotifyDismissed: true })
  )
})
