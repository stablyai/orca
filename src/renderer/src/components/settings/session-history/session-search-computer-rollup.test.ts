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

/** The real pane beside servers a, b and c; `save` stands for a switch's trip to the server. */
async function openPane(save: (id: string) => Promise<void>) {
  const on: Record<string, boolean> = { a: false, b: false, c: false }
  const answer = (id: string) => ({ enabled: on[id], phase: 'current', degradedRoots: [] })
  const unused = { createdAt: 0, updatedAt: 0, lastUsedAt: null, runtimeId: null, endpoints: [] }
  const environments = Object.keys(on).map((id) => ({
    ...unused,
    id,
    name: id,
    preferredEndpointId: '',
    orcadDeployment: { kind: 'wsl' as const, distro: id, localPort: 1, remotePort: 1 }
  }))
  vi.stubGlobal('api', {
    ui: { set: async () => {} },
    runtimeEnvironments: { list: async () => environments },
    aiVault: {
      searchStatus: async (hostId: string) => answer(hostId.replace('runtime:', '')),
      setSearchEnabled: async (hostId: string, enabled: boolean) => {
        const id = hostId.replace('runtime:', '')
        await save(id)
        on[id] = enabled
        return answer(id)
      }
    }
  })
  const setHost = (id: string, state: 'ready' | 'distro-stopped') =>
    useAppStore.setState(({ wslHostStatuses }) => ({
      wslHostStatuses: {
        ...wslHostStatuses,
        [id]: { environmentId: id, distro: id, state, detail: null }
      }
    }))
  useAppStore.setState({ runtimeEnvironments: environments })
  environments.forEach(({ id }) => setHost(id, 'ready'))
  const props = { settings: getDefaultSettings('/home/u'), updateSettings: async () => {} }
  const pane = createElement(SessionHistorySettingsPane, props)
  const page = createElement(ConfirmationDialogProvider, null, pane)
  await act(async () => render(createElement(TooltipProvider, null, page)))
  const click = (role: 'button' | 'switch', name: string) =>
    act(async () => screen.getByRole(role, { name }).click())
  return { on, setHost, click }
}

it('can turn a server on again after another client turned it off mid-run', async () => {
  const slow = Promise.withResolvers<void>()
  const { on, click } = await openPane(async (id) => {
    await (id === 'b' && slow.promise)
  })
  await click('button', 'Enable everywhere')
  expect(on).toEqual({ a: true, b: false, c: false })
  on.a = false
  await act(async () => slow.resolve())
  await click('button', 'Enable everywhere')
  expect(on).toEqual({ a: true, b: true, c: true })
})

it('keeps a failure only while it is the newest try of its own computer', async () => {
  const slow = Promise.withResolvers<void>()
  const failing = new Set(['a', 'c'])
  const { on, setHost, click } = await openPane(async (id) => {
    await (id === 'b' && slow.promise)
    if (failing.has(id)) {
      throw new Error('save failed')
    }
  })
  const failures = () => screen.queryAllByText(/Could not change session search/)
  await click('switch', 'Search sessions on c')
  await act(async () => setHost('c', 'distro-stopped'))
  await click('button', 'Enable everywhere')
  failing.delete('a')
  await click('switch', 'Search sessions on a')
  await act(async () => slow.resolve())
  expect(on).toEqual({ a: true, b: true, c: false })
  expect(failures().map((line) => line.textContent)).toEqual([
    'Could not change session search on c. Try again.'
  ])
})
