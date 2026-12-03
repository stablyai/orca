// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { Toaster, toast } from 'sonner'
import { useAppStore } from '@/store/index'
import type { RuntimeClientEvent } from '../../../../shared/remote-runtime/session-graph/runtime-client-events'
import { showRemoteAgentHookInstallToast } from './remote-agent-hook-install-toast'

const host = { id: 'fixture', name: 'Build box', createdAt: 1 }
const installed = {
  type: 'remoteAgentHooksAdded',
  installId: 'c98ea305-1ba7-40e2-878a-585ccfa8baef',
  agents: ['claude']
} satisfies RuntimeClientEvent

afterEach(() => {
  act(() => toast.dismiss())
  cleanup()
})

it('opens Agents settings for the host and shows its notice only once across replay', async () => {
  render(<Toaster />)
  act(() => showRemoteAgentHookInstallToast(host, installed))
  const settings = await screen.findByRole('button', { name: 'Settings' })
  expect(screen.getByText('Hooks added on Build box')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy()
  fireEvent.click(settings)

  expect(useAppStore.getState()).toMatchObject({
    activeView: 'settings',
    settingsNavigationTarget: {
      pane: 'agents',
      hostScope: { kind: 'environment', environmentId: 'fixture' }
    }
  })
  act(() => showRemoteAgentHookInstallToast(host, installed))
  expect(
    toast.getToasts().filter((item) => 'title' in item && item.title === 'Hooks added on Build box')
  ).toHaveLength(1)
})

it('shows nothing when the install added no hooks', () => {
  const count = toast.getToasts().length
  showRemoteAgentHookInstallToast({ ...host, id: 'no-hooks-fixture' }, { ...installed, agents: [] })
  expect(toast.getToasts()).toHaveLength(count)
})
