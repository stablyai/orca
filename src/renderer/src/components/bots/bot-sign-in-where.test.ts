// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { botSignInWhereText, useBotSignInWhere } from './bot-sign-in-where'

const hoisted = vi.hoisted(() => ({ windows: true }))
vi.mock('@/lib/files/os-open/windows-path-access', async (original) => ({
  ...(await original<object>()),
  isWindowsDesktopClient: () => hoisted.windows
}))

const here = { hostLabel: null, onThisComputer: true, windowsWithWslHost: false }

it('names the WSL host a bot is not signed in on', () => {
  expect(botSignInWhereText({ ...here, agent: 'Claude', hostLabel: 'Ubuntu (WSL)' })).toBe(
    'Claude isn’t signed in on Ubuntu (WSL).'
  )
})

it('says a Windows bot does not use a sign-in made in WSL', () => {
  expect(botSignInWhereText({ ...here, agent: 'Claude', windowsWithWslHost: true })).toBe(
    'Claude isn’t signed in on Windows. Signed in inside WSL? Make the bot on your WSL host instead.'
  )
})

it('says this computer when there is no WSL host to point at', () => {
  expect(botSignInWhereText({ ...here, agent: 'Codex' })).toBe(
    'Codex isn’t signed in on this computer.'
  )
})

it('never says this computer or Windows for a server bot whose name is unknown', () => {
  expect(
    botSignInWhereText({
      ...here,
      agent: 'Claude',
      onThisComputer: false,
      windowsWithWslHost: true
    })
  ).toBe('Claude isn’t signed in on the computer running this bot.')
})

const HOSTS = 5000

/** A large host catalog that counts how many of its entries selectors visit. */
function countedCatalog(wslLast: boolean): { catalog: never; visits: () => number } {
  const environments = Array.from({ length: HOSTS }, (_, index) => ({
    id: `server-${index}`,
    name: `Server ${index}`,
    endpoints: [],
    preferredEndpointId: null,
    ...(wslLast && index === HOSTS - 1
      ? { orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' } }
      : {})
  }))
  let visits = 0
  const catalog: unknown[] = []
  environments.forEach((environment, index) => {
    Object.defineProperty(catalog, index, {
      enumerable: true,
      get: () => {
        visits++
        return environment
      }
    })
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the selectors read only id, name and orcadDeployment
  return { catalog: catalog as never, visits: () => visits }
}

/** Visits after the store has taken the catalog, so only the hook's reads count. */
function setCatalog(counted: { catalog: never; visits: () => number }): number {
  act(() => useAppStore.setState({ runtimeEnvironments: counted.catalog }))
  return counted.visits()
}

function unrelatedStoreWrites(count: number): void {
  for (let write = 0; write < count; write++) {
    act(() => useAppStore.setState({ rightSidebarWidth: 300 + write }))
  }
}

beforeEach(() => {
  hoisted.windows = true
})

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('scans the host catalog once per catalog, not on every store write', () => {
  const first = countedCatalog(true)
  const stored = setCatalog(first)
  const { result } = renderHook(() => useBotSignInWhere(LOCAL_EXECUTION_HOST_ID, 'Claude', true))
  expect(result.current).toBe(
    'Claude isn’t signed in on Windows. Signed in inside WSL? Make the bot on your WSL host instead.'
  )
  const afterMount = first.visits()
  expect(afterMount - stored).toBeLessThanOrEqual(HOSTS)
  unrelatedStoreWrites(50)
  expect(first.visits()).toBe(afterMount)

  const next = countedCatalog(false)
  setCatalog(next)
  expect(result.current).toBe('Claude isn’t signed in on this computer.')
  const afterChange = next.visits()
  unrelatedStoreWrites(50)
  expect(next.visits()).toBe(afterChange)
})

it('names a server bot from a large catalog without rescanning it per store write', () => {
  const counted = countedCatalog(false)
  const { visits } = counted
  setCatalog(counted)
  const hostId: ExecutionHostId = toRuntimeExecutionHostId(`server-${HOSTS - 1}`)
  const { result } = renderHook(() => useBotSignInWhere(hostId, 'Codex', true))
  expect(result.current).toBe(`Codex isn’t signed in on Server ${HOSTS - 1}.`)
  const afterMount = visits()
  unrelatedStoreWrites(50)
  expect(visits()).toBe(afterMount)
})

it('reads no host catalog while the sign-in line is not owed', () => {
  const counted = countedCatalog(true)
  const stored = setCatalog(counted)
  const local = renderHook(() => useBotSignInWhere(LOCAL_EXECUTION_HOST_ID, 'Claude', false))
  const remote = renderHook(() =>
    useBotSignInWhere(toRuntimeExecutionHostId('server-1'), 'Claude', false)
  )
  unrelatedStoreWrites(20)
  expect(local.result.current).toBeNull()
  expect(remote.result.current).toBeNull()
  expect(counted.visits()).toBe(stored)
})

it('ignores WSL hosts off Windows', () => {
  hoisted.windows = false
  const counted = countedCatalog(true)
  const stored = setCatalog(counted)
  const { result } = renderHook(() => useBotSignInWhere(LOCAL_EXECUTION_HOST_ID, 'Claude', true))
  unrelatedStoreWrites(20)
  expect(result.current).toBe('Claude isn’t signed in on this computer.')
  expect(counted.visits()).toBe(stored)
})
