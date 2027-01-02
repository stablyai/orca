import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import type { RuntimeEnvironmentStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import type { PublicKnownRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { openOrcaChatLink } from './open-orca-chat-link'
import { orcaChatLinkHost } from './orca-chat-link-host'

const callRuntimeRpc = vi.hoisted(() =>
  vi.fn<
    (
      target: RuntimeClientTarget,
      method: string,
      params?: unknown,
      options?: { wake?: boolean; personAsked?: boolean; signal?: AbortSignal }
    ) => Promise<unknown>
  >()
)

vi.mock('sonner', () => ({ toast: { error: vi.fn(), info: vi.fn() } }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc }))

const HOST_A = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
const HOST_B = 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB'
const HOST_C = 'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC'
const HOST_D = 'DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD'
const LOCAL: RuntimeClientTarget = { kind: 'local' }

const server = (environmentId: string): RuntimeClientTarget => ({
  kind: 'environment',
  environmentId
})

type Snapshot = NonNullable<RuntimeEnvironmentStatus['snapshot']>

function contact(environmentId: string, snapshot: Partial<Snapshot>): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host lookup reads only the contact.
  const entry = { status: snapshot.status, snapshot, checkedAt: 1 } as RuntimeEnvironmentStatus
  useAppStore.setState((state) => ({
    runtimeStatusByEnvironmentId: new Map(state.runtimeStatusByEnvironmentId).set(
      environmentId,
      entry
    )
  }))
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only its presence is read.
const answer = { runtimeId: 'rt' } as Snapshot['status']
const live: Partial<Snapshot> = { transport: 'ready', verification: 'verified', status: answer }
const checking: Partial<Snapshot> = { transport: 'ready', verification: 'checking', status: null }
const down: Partial<Snapshot> = { transport: 'disconnected', status: answer }

beforeEach(() => {
  useAppStore.setState({
    runtimeEnvironmentCatalogHydrated: true,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these flows read id, name, peerFingerprint.
    runtimeEnvironments: [
      { id: 'env_b', name: 'Host B', peerFingerprint: HOST_B },
      { id: 'env_c', name: 'Host C', peerFingerprint: HOST_C }
    ] as unknown as PublicKnownRuntimeEnvironment[]
  })
  callRuntimeRpc.mockImplementation(async (target, method) => {
    if (method === 'status.get') {
      return { runtimeId: 'rt_a', peerFingerprint: HOST_A }
    }
    return target.kind === 'environment' && target.environmentId === 'env_b'
      ? { location: null, pairedServer: 'env_c_on_b', pairedServerFingerprint: HOST_C }
      : { location: null, lost: 'terminal' }
  })
})

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  callRuntimeRpc.mockReset()
  vi.mocked(toast.error).mockReset()
})

const lookups = () =>
  callRuntimeRpc.mock.calls
    .filter(([, method]) => method !== 'status.get')
    .map(([target, method]) => [target, method])

it('only looks a worker up without waking, on the paired server it is sent on to as well', async () => {
  contact('env_b', live)
  contact('env_c', live)
  await openOrcaChatLink('orca://dispatch/ctx_0123456789ab', server('env_b'))
  expect(lookups()).toEqual([
    [server('env_b'), 'orchestration.partyLocation'],
    [server('env_c'), 'orchestration.partyLocation']
  ])
  const rpcOptions = callRuntimeRpc.mock.calls
    .filter(([, method]) => method !== 'status.get')
    .map(([, , , options]) => ({ wake: options?.wake, personAsked: options?.personAsked }))
  expect(rpcOptions).toEqual([
    { wake: false, personAsked: false },
    { wake: false, personAsked: false }
  ])
})

it('asks no host for a hostless link on an offline paired host, nor redirects onto an offline host', async () => {
  contact('env_b', down)
  await openOrcaChatLink('orca://dispatch/ctx_0123456789ab', server('env_b'))
  expect(lookups()).toEqual([])
  expect(vi.mocked(toast.error).mock.calls).toEqual([
    [
      "This chat is on Host B, which isn't connected. Connect it, then open the link again.",
      { id: 'orca-chat-link' }
    ]
  ])

  vi.mocked(toast.error).mockReset()
  contact('env_b', live)
  contact('env_c', down)
  await openOrcaChatLink('orca://dispatch/ctx_0123456789ab', server('env_b'))
  expect(lookups()).toEqual([[server('env_b'), 'orchestration.partyLocation']])
})

it('asks the host the link names, never the one that shows it', async () => {
  contact('env_c', live)
  await openOrcaChatLink(`orca://dispatch/ctx_0123456789ab?host=${HOST_C}`, server('env_b'))
  await openOrcaChatLink(`orca://dispatch/ctx_0123456789ab?host=${HOST_A}`, server('env_b'))
  expect(lookups()).toEqual([
    [server('env_c'), 'orchestration.partyLocation'],
    [LOCAL, 'orchestration.partyLocation']
  ])
})

it('asks no host for a malformed link, an unknown host, or one that is not connected', async () => {
  contact('env_b', down)
  await openOrcaChatLink('orca://dispatch/ctx_0123456789ab?host=1', LOCAL)
  expect(toast.error).not.toHaveBeenCalled()
  await openOrcaChatLink(`orca://dispatch/ctx_0123456789ab?host=${HOST_D}`, LOCAL)
  await openOrcaChatLink(`orca://dispatch/ctx_0123456789ab?host=${HOST_B}`, LOCAL)
  expect(vi.mocked(toast.error).mock.calls).toEqual([
    ['This chat is on a computer that this Orca is not paired with.', { id: 'orca-chat-link' }],
    [
      "This chat is on Host B, which isn't connected. Connect it, then open the link again.",
      { id: 'orca-chat-link' }
    ]
  ])
  expect(lookups()).toEqual([])
})

it('opens nothing once the reader moved on while the host connected', async () => {
  contact('env_b', checking)
  const link = `orca://dispatch/ctx_0123456789ab?host=${HOST_B}`
  const moved = openOrcaChatLink(link, LOCAL)
  useAppStore.setState({ activeWorktreeId: 'folder:elsewhere' })
  contact('env_b', live)
  await moved
  expect(lookups()).toEqual([])

  contact('env_b', checking)
  const replaced = openOrcaChatLink(link, LOCAL)
  await openOrcaChatLink('orca://dispatch/ctx_0123456789ab', LOCAL)
  contact('env_b', live)
  await replaced
  expect(lookups()).toEqual([[LOCAL, 'orchestration.partyLocation']])
})

it('waits for a connection Orca is still making, but not past its limit', async () => {
  contact('env_b', checking)
  const connected = orcaChatLinkHost(HOST_B)
  await vi.waitFor(() => expect(callRuntimeRpc).toHaveBeenCalled())
  contact('env_b', live)
  expect(await connected).toEqual({ kind: 'host', target: server('env_b') })
  contact('env_b', checking)
  expect(await orcaChatLinkHost(HOST_B, 5)).toEqual({ kind: 'offline', name: 'Host B' })
  useAppStore.setState({ runtimeEnvironmentCatalogHydrated: false })
  expect(await orcaChatLinkHost(HOST_D, 5)).toEqual({ kind: 'unpaired' })

  // A stalled local identity read still settles within the overall timeout.
  useAppStore.setState({ runtimeEnvironmentCatalogHydrated: true })
  contact('env_b', live)
  callRuntimeRpc.mockImplementation(() => new Promise(() => undefined))
  expect(await orcaChatLinkHost(HOST_B, 5)).toEqual({ kind: 'host', target: server('env_b') })
})
