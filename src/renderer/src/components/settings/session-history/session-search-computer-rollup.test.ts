// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { useAppStore } from '@/store/index'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import {
  orderSessionSearchServers,
  type SessionSearchComputerState
} from './session-search-computer-rollup'
import { SessionHistorySettingsPane } from './SessionHistorySettingsPane'

afterEach(cleanup)

const server = (name: string, state: SessionSearchComputerState) => ({ id: name, name, state })

it('keeps every row in place when a server is turned on', () => {
  const others = [server('offline-box', 'offline'), server('lab-win', 'on')]
  const names = (gpu: SessionSearchComputerState): string[] =>
    orderSessionSearchServers([...others, server('gpu-runner', gpu)]).map((entry) => entry.name)
  const order = ['gpu-runner', 'lab-win', 'offline-box']
  expect(names('off')).toEqual(order)
  expect(names('on')).toEqual(order)
})

it('can turn a server on again after another client turned it off mid-run', async () => {
  const on: Record<string, boolean> = { 'runtime:a': false, 'runtime:b': false }
  const answer = (id: string) => ({ enabled: on[id], phase: 'current', degradedRoots: [] })
  const slow = Promise.withResolvers<void>()
  const unused = { createdAt: 0, updatedAt: 0, lastUsedAt: null, runtimeId: null, endpoints: [] }
  const environments = ['a', 'b'].map((id) => ({
    ...unused,
    id,
    name: id,
    preferredEndpointId: '',
    orcadDeployment: { kind: 'wsl' as const, distro: id, localPort: 1, remotePort: 1 }
  }))
  vi.stubGlobal('api', {
    runtimeEnvironments: { list: async () => environments },
    aiVault: {
      searchStatus: async (id: string) => answer(id),
      setSearchEnabled: async (id: string, enabled: boolean) => {
        await (id === 'runtime:b' && slow.promise)
        on[id] = enabled
        return answer(id)
      }
    }
  })
  useAppStore.setState({
    runtimeEnvironments: environments,
    wslHostStatuses: {
      a: { environmentId: 'a', distro: 'a', state: 'ready', detail: null },
      b: { environmentId: 'b', distro: 'b', state: 'ready', detail: null }
    }
  })
  const props = { settings: getDefaultSettings('/home/u'), updateSettings: async () => {} }
  const pane = createElement(SessionHistorySettingsPane, props)
  const page = createElement(ConfirmationDialogProvider, null, pane)
  await act(async () => render(createElement(TooltipProvider, null, page)))
  const enableEverywhere = () =>
    act(async () => screen.getByRole('button', { name: 'Enable everywhere' }).click())

  await enableEverywhere()
  expect(on).toEqual({ 'runtime:a': true, 'runtime:b': false })
  on['runtime:a'] = false
  await act(async () => slow.resolve())
  await enableEverywhere()
  expect(on).toEqual({ 'runtime:a': true, 'runtime:b': true })
})
