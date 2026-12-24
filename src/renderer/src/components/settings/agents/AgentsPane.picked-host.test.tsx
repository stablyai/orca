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

/** Settings > Agents with a server picked; `hooksLeft` holds and fills its replies to a switch-off. */
function renderPicked(
  picked: Record<string, unknown>,
  hooksLeft?: () => Promise<string[] | undefined>
) {
  const savedTo: unknown[] = []
  vi.spyOn(rpc, 'callRuntimeRpc').mockImplementation(
    async (target: unknown, method: unknown, params?: unknown) => {
      if (method === 'settings.update') {
        savedTo.push(target)
        Object.assign(picked, params)
        const hooksLeftOnAgents = await hooksLeft?.()
        return { settings: { ...picked }, hooksLeftOnAgents }
      }
      if (method === 'settings.get') {
        return { settings: { ...picked } }
      }
      throw new Error('not served')
    }
  )
  const saveHere = vi.fn(async () => {})
  useAppStore.setState({ updateSettings: saveHere, updateSettingsOrThrow: saveHere })
  const pane = (environmentId: string) => (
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
            target: { kind: 'environment', environmentId },
            available: true
          }}
        />
      </PickedSettingsHostProvider>
    </TooltipProvider>
  )
  const view = render(pane('server'))
  const pick = (environmentId: string) => view.rerender(pane(environmentId))
  return { savedTo, saveHere, pick }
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

it('names what a switch-off left behind only while that switch-off is the latest one shown', async () => {
  const failed = vi.spyOn(toast, 'error')
  const replies: (() => void)[] = []
  const picked = { agentStatusHooksEnabled: true, claudeSubagentNavigationEnabled: true }
  const { pick } = renderPicked(picked, async () => {
    await new Promise<void>((resolve) => replies.push(resolve))
    return picked.agentStatusHooksEnabled ? undefined : ['gemini', 'cursor']
  })
  const flip = async (checked: boolean) => {
    const hooks = await screen.findByRole('switch', { name: 'Agent status hooks', checked })
    await waitFor(() => expect(hooks.hasAttribute('disabled')).toBe(false))
    await act(async () => {
      fireEvent.click(hooks)
    })
  }
  const answer = (reply: number) => act(async () => replies[reply]())

  await flip(true)
  await flip(false)
  await answer(0)
  await answer(1)
  expect(failed).not.toHaveBeenCalled()

  await flip(true)
  pick('other')
  pick('server')
  await answer(2)
  expect(failed).not.toHaveBeenCalled()
  await flip(false)
  await answer(3)

  await flip(true)
  await answer(4)
  expect(failed.mock.calls).toEqual([
    [
      'Couldn’t remove CLI hooks for Gemini and Cursor',
      // Its own id, so a failed save on that computer never merges with it.
      { id: 'agent-hooks-left:server' }
    ]
  ])

  await flip(false)
  await answer(5)
  await flip(true)
  cleanup()
  await answer(6)
  expect(failed).toHaveBeenCalledOnce()
})
