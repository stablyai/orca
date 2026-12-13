// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { createGlobalSettingsFixture } from '../../../../../shared/settings/global-settings-test-fixture'
import { AgentCliUpdateCheckSetting } from './AgentsPane'

const initial = useAppStore.getState()
afterEach(() => {
  vi.useRealTimers()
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
it('defaults to Off and saves the compatible mode pair', async () => {
  const save = show()
  expect(screen.getByText('Ask once when a CLI update is available')).toBeTruthy()
  expect(screen.getByRole('radio', { name: 'Off', checked: true })).toBeTruthy()
  fireEvent.click(screen.getByRole('radio', { name: 'Auto-update' }))
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith({ agentCliUpdateMode: 'auto', checkAgentCliUpdates: true })
  )
  fireEvent.click(screen.getByRole('radio', { name: 'Off' }))
  expect(save).toHaveBeenCalledWith({ agentCliUpdateMode: 'off', checkAgentCliUpdates: false })
})
it('does not promise a prompt to a connected team member without update rules', () => {
  useAppStore.setState({
    orcaProfileAuthStatus: {
      activeProfileId: 'a',
      configured: true,
      persistence: 'memory-only',
      state: 'connected',
      cloud: {
        cloudProfileId: 'a',
        userId: 'a',
        email: 'person@example.com',
        linkedAt: 0,
        activeOrgId: 'org'
      },
      capabilities: { flags: {}, refreshedAt: 1, refreshedAtSource: 'server' }
    }
  })
  show()
  expect(screen.getByText('Orca won’t check for CLI updates')).toBeTruthy()
  expect(screen.queryByText('Ask once when a CLI update is available')).toBeNull()
})
it('keeps the paired host reminder switch editable without a policy', () => {
  vi.stubGlobal('__ORCA_WEB_CLIENT__', true)
  const save = show()
  expect(screen.queryByRole('radio', { name: 'Auto-update' })).toBeNull()
  expect(screen.getByRole('radio', { name: 'Off', checked: true })).toBeTruthy()
  fireEvent.click(screen.getByRole('radio', { name: 'Update reminder' }))
  expect(save).toHaveBeenCalledWith({ checkAgentCliUpdates: true })
})
it.each([undefined, 'auto'] as const)('locks every team segment for %s', (agentCliUpdateMode) => {
  vi.useFakeTimers({ toFake: ['Date'], now: 10000 })
  useAppStore.setState({
    orcaProfileAuthStatus: {
      activeProfileId: 'a',
      configured: true,
      persistence: 'memory-only',
      state: 'connected' as const,
      cloud: { cloudProfileId: 'a', userId: 'a', email: 'person@example.com', linkedAt: 0 },
      capabilities: {
        refreshedAt: 1,
        receivedAt: 10000,
        refreshedAtSource: 'server',
        flags: { team_settings: true },
        teamPolicy: { orgIds: ['a'], agentCliUpdateMode, updateDelayDays: 2 }
      }
    }
  })
  const save = show()
  expect(
    screen.getByText(agentCliUpdateMode ? 'Managed by your team' : 'Waiting for team policy')
  ).toBeTruthy()
  expect(
    screen.getByRole('radio', { name: agentCliUpdateMode ? 'Auto-update' : 'Off', checked: true })
  ).toBeTruthy()
  for (const radio of screen.getAllByRole('radio')) {
    expect(radio.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(radio)
  }
  expect(save).not.toHaveBeenCalled()
})
