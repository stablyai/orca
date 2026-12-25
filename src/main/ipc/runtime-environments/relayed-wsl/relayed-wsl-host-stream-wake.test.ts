// QA: a Mac's status feed re-subscribed to a relayed WSL host the moment it stopped idle, untagged,
// and the host's machine took that as a person's call and relaunched it; the distro never stopped.
// A relayed stream is the window's own unless a person's act marked it wake.
import { expect, it, vi } from 'vitest'

const { opened } = vi.hoisted(() => ({
  opened: new Array<{ idlePassive?: boolean; personAsked?: boolean }>()
}))
vi.mock('../managed-orcad/runtime-environment-managed-tunnel', () => ({
  resolveManagedRuntimeEnvironment: async () => ({ id: 'windows', name: 'Windows' })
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

const open = (preparation?: { background?: boolean; wake?: boolean; personAsked?: boolean }) =>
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
  expect(opened.at(-1)).toMatchObject({ idlePassive: true, personAsked: false })
  await open({ background: true, wake: true, personAsked: true })
  expect(opened.at(-1)).toMatchObject({ idlePassive: true, personAsked: false })
})

it('leaves a stream a person opened untagged, so it may wake the host', async () => {
  await open({ wake: true })
  expect(opened.at(-1)).toMatchObject({ idlePassive: false, personAsked: false })
  // Only a one-shot call sent as an abortable stream carries an explicit act.
  await open({ wake: true, personAsked: true })
  expect(opened.at(-1)).toMatchObject({ idlePassive: false, personAsked: true })
})
