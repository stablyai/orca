// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store/index'
import * as rpc from '@/runtime/rpc/calls/runtime-rpc-call'
import { createGlobalSettingsFixture } from '../../../../../shared/settings/global-settings-test-fixture'
import { PickedSettingsHostProvider } from '../host-scope/setting-scope-label'
import { AgentsPane } from './AgentsPane'

const initial = useAppStore.getState()
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  useAppStore.setState(initial, true)
})

it('saves the hooks and subagent switches on the picked computer, never on this one', async () => {
  const picked: Record<string, unknown> = {
    agentStatusHooksEnabled: false,
    claudeSubagentNavigationEnabled: true
  }
  vi.spyOn(rpc, 'callRuntimeRpc').mockImplementation(
    async (target: unknown, method: unknown, params?: unknown) => {
      expect(target).toEqual({ kind: 'environment', environmentId: 'server' })
      if (method === 'settings.update') {
        Object.assign(picked, params)
      }
      if (method === 'settings.get' || method === 'settings.update') {
        return { settings: { ...picked } }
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

  const hooks = await screen.findByRole('switch', { name: 'Agent status hooks', checked: false })
  const subagents = screen.getByRole('switch', { name: 'Claude CLI subagent shortcuts' })
  await act(async () => {
    fireEvent.click(hooks)
  })
  await act(async () => {
    fireEvent.click(subagents)
  })

  await waitFor(() =>
    expect(picked).toEqual({
      agentStatusHooksEnabled: true,
      claudeSubagentNavigationEnabled: false
    })
  )
  expect(saveHere).not.toHaveBeenCalled()
})
