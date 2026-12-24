// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store/index'
import * as rpc from '@/runtime/rpc/calls/runtime-rpc-call'
import { createGlobalSettingsFixture } from '../../../../../shared/settings/global-settings-test-fixture'
import { PickedSettingsHostProvider } from '../host-scope/setting-scope-label'
import { AgentsPane } from './AgentsPane'

const initial = useAppStore.getState()
const server = { kind: 'environment', environmentId: 'server' }
beforeEach(() => {
  // A page that still lists this computer's rows reads this machine's screen state.
  vi.stubGlobal('api', { agentAwake: { needsScreenOn: async () => false } })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  useAppStore.setState(initial, true)
})

/** Settings > Agents with a server picked whose hooks can be left behind by a switch-off. */
function renderPicked(picked: Record<string, unknown>, statuses: unknown[] = []) {
  const savedTo: unknown[] = []
  vi.spyOn(rpc, 'callRuntimeRpc').mockImplementation(
    async (target: unknown, method: unknown, params?: unknown) => {
      if (method === 'settings.update') {
        savedTo.push(target)
        Object.assign(picked, params)
      }
      if (method === 'settings.get' || method === 'settings.update') {
        return { settings: { ...picked } }
      }
      if (method === 'agentHooks.status') {
        return { enabled: picked.agentStatusHooksEnabled, statuses }
      }
      throw new Error('not served')
    }
  )
  const saveHere = vi.fn(async () => {})
  useAppStore.setState({ updateSettings: saveHere, updateSettingsOrThrow: saveHere })
  render(
    <TooltipProvider>
      <PickedSettingsHostProvider value="Build server">
        <AgentsPane
          // This computer's hooks are on, and it edits them per agent.
          settings={createGlobalSettingsFixture({
            agentStatusHooksEnabled: true,
            agentHookAdmission: { version: 3, phase: 'settled' }
          })}
          updateSettings={saveHere}
          hostScope={{
            target: { kind: 'environment', environmentId: 'server' },
            available: true
          }}
        />
      </PickedSettingsHostProvider>
    </TooltipProvider>
  )
  return { savedTo, saveHere }
}

it('saves the hooks and subagent switches on the picked computer, never on this one', async () => {
  const picked = { agentStatusHooksEnabled: false, claudeSubagentNavigationEnabled: true }
  const { savedTo, saveHere } = renderPicked(picked)

  const hooks = await screen.findByRole('switch', { name: 'Agent status hooks', checked: false })
  await act(async () => {
    fireEvent.click(hooks)
  })
  await act(async () => {
    fireEvent.click(screen.getByRole('switch', { name: 'Claude CLI subagent shortcuts' }))
  })

  await waitFor(() =>
    expect(picked).toEqual({
      agentStatusHooksEnabled: true,
      claudeSubagentNavigationEnabled: false
    })
  )
  expect(savedTo).toEqual([server, server])
  expect(saveHere).not.toHaveBeenCalled()
})

it('names the agents whose hooks the picked computer could not remove', async () => {
  const failed = vi.spyOn(toast, 'error')
  const row = { configPath: '', detail: null }
  renderPicked({ agentStatusHooksEnabled: true, claudeSubagentNavigationEnabled: true }, [
    { ...row, agent: 'gemini', state: 'error', managedHooksPresent: false },
    { ...row, agent: 'cursor', state: 'partial', managedHooksPresent: true },
    { ...row, agent: 'claude', state: 'skipped', managedHooksPresent: false }
  ])

  const hooks = await screen.findByRole('switch', { name: 'Agent status hooks', checked: true })
  await waitFor(() => expect(hooks.hasAttribute('disabled')).toBe(false))
  await act(async () => {
    fireEvent.click(hooks)
  })

  await waitFor(() => expect(failed).toHaveBeenCalledOnce())
  expect(failed.mock.calls[0][0]).toBe('Couldn’t remove CLI hooks for Gemini and Cursor')
})
