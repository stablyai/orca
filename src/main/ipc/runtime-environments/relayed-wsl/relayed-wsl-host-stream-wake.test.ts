// QA: a Mac's status feed re-subscribed to a relayed WSL host the moment it stopped idle, untagged,
// and the host's machine took that as a person's call and relaunched it; the distro never stopped.
// A relayed stream is the window's own unless a person's act marked it wake.
import { expect, it, vi } from 'vitest'

const { opened, parent } = vi.hoisted(() => ({
  opened: new Array<{ idlePassive?: boolean }>(),
  parent: { id: 'windows', name: 'Windows', pairingRevision: 7 }
}))
vi.mock('../../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: async () => parent
}))
vi.mock('../managed-orcad/runtime-environment-managed-tunnel', () => ({
  resolveManagedRuntimeEnvironment: async () => ({ ...parent, pairingRevision: 8 })
}))
vi.mock('../../../../shared/remote-runtime/host-catalog/runtime-environments', async (actual) => ({
  ...(await actual<object>()),
  getPreferredPairedRuntimeConnection: () => ({ endpoint: 'ws://127.0.0.1:1' })
}))
vi.mock('../connections/runtime-environment-relay-host-link', () => ({
  openRelayHostLink: () => {}
}))
vi.mock('../relayed-wsl/relayed-wsl-host-calls', () => ({
  relayedWslHostRefusal: () => null,
  subscribeRelayedWslHost: async (
    _connection: unknown,
    _id: string,
    _host: string,
    stream: { idlePassive?: boolean }
  ) => {
    opened.push(stream)
    return { requestId: 'r', close: () => {}, sendBinary: () => true }
  }
}))

const { subscribeRuntimeEnvironment } =
  await import('../requests/runtime-environment-subscription-routing')

const open = (preparation?: { background?: boolean; wake?: boolean }) =>
  subscribeRuntimeEnvironment(
    '/data',
    'windows',
    'agentSession.subscribeStatus',
    {},
    5_000,
    { onEvent: () => {}, onClose: () => {} },
    undefined,
    undefined,
    preparation,
    'runtime:wsl-ubuntu'
  )

it('tags a relayed stream nobody asked for, so its machine never wakes the host for it', async () => {
  await open()
  expect(opened.at(-1)?.idlePassive).toBe(true)
  await open({ background: true })
  expect(opened.at(-1)?.idlePassive).toBe(true)
})

it('leaves a stream a person opened untagged, so it may wake the host', async () => {
  await open({ wake: true })
  expect(opened.at(-1)?.idlePassive).toBe(false)
})

it.each([7, 8])(
  'does not open a terminal on a replacement parent (revision %i at admission)',
  async (revision) => {
    const { subscribeRuntimeEnvironmentForDocument } =
      await import('../subscriptions/runtime-environment-document-subscription')
    parent.pairingRevision = revision
    opened.length = 0
    const subscription = subscribeRuntimeEnvironmentForDocument(
      {
        getUserDataPath: () => '/data',
        pendingSubscriptions: new Map(),
        remoteRuntimeSubscriptions: new Map(),
        recordLayoutFrame() {}
      },
      {
        hostId: 1,
        isCurrent: () => true,
        isGone: () => false,
        send() {},
        watchRetirement: () => ({ signal: new AbortController().signal, dispose() {} })
      },
      {
        selector: 'relayed-wsl:windows:wsl%3AUbuntu',
        method: 'terminal.multiplex',
        expectedEnvironmentPairingRevision: 7
      }
    )
    await expect(subscription).rejects.toThrow(/pairing changed/)
    expect(opened).toEqual([])
  }
)
