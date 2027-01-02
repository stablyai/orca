// Perf contract (#69567): open inner repos on a paired computer share two connections across all
// windows, so a focus dials no new ones.
import { afterEach, expect, it, vi } from 'vitest'
import type * as RuntimeEnvironments from '#shared/remote-runtime/host-catalog/runtime-environments'
import type { subscribeRemoteRuntimeTransport } from '#shared/remote-runtime/requests/remote-runtime-subscription-transport'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'

type Read = { path: string; answer: () => void; isOpen: () => boolean }

const host = vi.hoisted((): { dials: number; started: Read[] } => ({ dials: 0, started: [] }))
const { started } = host

vi.mock('#shared/remote-runtime/requests/remote-runtime-subscription-transport', () => ({
  subscribeRemoteRuntimeTransport: async (
    ...[, , params, , callbacks, options]: Parameters<typeof subscribeRemoteRuntimeTransport>
  ) => {
    host.dials += 1
    let isOpen = true
    options?.signal?.addEventListener('abort', () => (isOpen = false))
    const reply: RuntimeRpcResponse<unknown> = {
      id: 'read',
      ok: true,
      result: {},
      _meta: { runtimeId: 'host' }
    }
    const begin = (sent: unknown, answer: () => void) =>
      host.started.push({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this test sends these params.
        path: (sent as { submodulePath: string }).submodulePath,
        answer,
        isOpen: () => isOpen
      })
    begin(params, () => callbacks.onResponse(reply))
    if (host.started.at(-1)?.path === 'refused') {
      throw new Error('refused')
    }
    return {
      requestId: 'read',
      close: () => {},
      sendBinary: () => false,
      sendRequest: (method: string, sent: unknown) =>
        new Promise((resolve) => method !== 'status.get' && begin(sent, () => resolve(reply)))
    }
  }
}))
vi.mock('../managed-orcad/runtime-environment-managed-tunnel', () => ({
  resolveManagedRuntimeEnvironment: async (_root: string, id: string) => ({ id, endpoints: [] })
}))
vi.mock('#shared/remote-runtime/host-catalog/runtime-environments', async (original) => ({
  ...(await original<typeof RuntimeEnvironments>()),
  getPreferredPairedRuntimeConnection: () => ({
    endpoint: 'ws://paired',
    hostPublicKeyB64: 'k',
    credential: { kind: 'token', deviceToken: 't' }
  })
}))
vi.mock('../connections/runtime-environment-relay-host-link', () => ({
  openRelayHostLink: vi.fn()
}))
vi.mock('#shared/remote-runtime/host-store/runtime-environment-usage-record', () => ({
  recordRuntimeEnvironmentUsage: vi.fn()
}))

const { subscribeRuntimeEnvironment } = await import('./runtime-environment-subscription-routing')

afterEach(() => {
  vi.useRealTimers()
  host.dials = 0
  started.length = 0
})

const settle = () => vi.advanceTimersByTimeAsync(0)

function read(environment: string, path: string, admissionTier = 'background') {
  const controller = new AbortController()
  const events: string[] = []
  const opened = subscribeRuntimeEnvironment(
    '/data',
    environment,
    'git.submoduleStatus',
    { submodulePath: path, uncommittedOnly: true, admissionTier },
    15_000,
    { onEvent: ({ type }) => events.push(type), onClose: () => {} },
    () => true,
    controller.signal
  ).catch(() => null)
  return { controller, events, opened }
}

it.each([10, 20])('keeps %i reads on two connections, also on the next focus', async (count) => {
  vi.useFakeTimers()
  const environment = `paired-${count}`
  for (const burst of [1, 2]) {
    started.length = 0
    const reads = Array.from({ length: count }, (_, index) => read(environment, `repo-${index}`))
    await settle()
    expect(started.map(({ path }) => path)).toEqual(['repo-0', 'repo-1'])
    reads[2].controller.abort()
    const edited = read(environment, 'edited', 'status')
    for (let done = 0; done < count; done += 1) {
      started[done].answer()
      await settle()
      expect(started.length - done - 1).toBeLessThanOrEqual(2)
    }
    expect(started.map(({ path }) => path)).not.toContain('repo-2')
    expect(started[2].path).toBe('edited')
    expect(edited.events).toEqual(['response'])
    expect(reads.filter(({ events }) => events.includes('response'))).toHaveLength(count - 1)
    expect({ burst, dials: host.dials }).toEqual({ burst, dials: 2 })
  }
})

it('gives the place of a closed or stuck read to the next one', async () => {
  vi.useFakeTimers()
  const reads = ['stuck', 'closed', 'next', 'last'].map((path) => read('paired', path))
  await settle()
  reads[1].controller.abort()
  await settle()
  expect(started.map(({ path }) => path)).toEqual(['stuck', 'closed', 'next'])
  expect(started[1].isOpen()).toBe(false)
  await vi.advanceTimersByTimeAsync(14_000)
  started[2].answer()
  await settle()
  expect(started.at(-1)?.path).toBe('last')
  await vi.advanceTimersByTimeAsync(1_000)
  expect(reads[0].events).toEqual(['error'])
  expect(started[0].isOpen()).toBe(false)
  started[3].answer()
  await settle()
  expect(reads[3].events).toEqual(['response'])
})

it.each(['cancelled', 'refused'])('sends nothing later for a %s read', async (path) => {
  vi.useFakeTimers()
  const { controller, events } = read('paired', path)
  await settle()
  expect(started).toHaveLength(1)
  if (path === 'cancelled') {
    controller.abort()
  }
  await vi.advanceTimersByTimeAsync(15_000)
  expect(events).toEqual([])
})
