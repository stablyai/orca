import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SshConnection } from './ssh-connection'

const { spawnProbe } = vi.hoisted(() => ({ spawnProbe: vi.fn() }))
vi.mock('./channels/ssh-connection-session-channels', () => ({
  spawnTrackedSystemSshChannel: spawnProbe
}))
vi.mock('../config/ssh-g-config-resolution', () => ({ resolveWithSshG: async () => null }))
const askpass = vi.hoisted((): { prompt?: () => void } => ({}))
vi.mock('../system-transport/system-ssh-askpass', () => ({
  createSystemSshAskpassBridge: async () => ({
    beginProbe: (hooks?: { onInteractionStart?: () => void }) => {
      askpass.prompt = hooks?.onInteractionStart
    },
    markConnected: () => undefined,
    wasCancelled: () => false,
    dispose: async () => undefined
  })
}))

const proxyClosed = 'Connection closed by UNKNOWN port 65535'
const proxyClosedBefore95 = `kex_exchange_identification: Connection closed by remote host\r\n${proxyClosed}`
const serverClosed = 'Connection closed by 203.0.113.8 port 22'
const channelDenied = 'channel 0: open failed: administratively prohibited: open failed'
const closedAfterPrompt = 'closed after prompt'
const forwardingDenied = `${channelDenied}\n${proxyClosed}`
const deniedDuringHandshake = `${channelDenied}\nkex_exchange_identification: Connection closed by remote host\n${proxyClosed}`

function connectionWithProbes(outcomes: string[], reuseConnections = false): SshConnection {
  spawnProbe.mockClear()
  spawnProbe.mockImplementation(() => {
    const channel = Object.assign(new EventEmitter(), { stderr: new EventEmitter() })
    const result = outcomes.length > 1 ? outcomes.shift() : outcomes[0]
    queueMicrotask(() => {
      if (result === 'ready') {
        channel.emit('data', Buffer.from('ORCA-SYSTEM-SSH-OK'))
        channel.emit('close', 0)
      } else {
        if (result === closedAfterPrompt) {
          askpass.prompt?.()
        }
        channel.stderr.emit(
          'data',
          Buffer.from(result === closedAfterPrompt ? proxyClosed : (result ?? ''))
        )
        channel.emit('close', 255)
      }
    })
    return channel
  })
  return new SshConnection(
    {
      id: 'proxy-retry',
      label: 'proxied server',
      host: 'server.example',
      port: 22,
      username: 'dev',
      proxyCommand: 'test-proxy',
      systemSshConnectionReuse: reuseConnections,
      // Skip host ~/.ssh default scans during fake-timer probes when ssh -G returns null.
      identityFileNone: true
    },
    { onStateChange: () => undefined, onCredentialRequest: async () => null }
  )
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

it.each([
  { first: proxyClosed, expected: 'connected' },
  { first: proxyClosedBefore95, expected: 'connected' },
  { first: forwardingDenied, expected: 'error' },
  { first: deniedDuringHandshake, expected: 'error' },
  { first: serverClosed, expected: 'error' }
])(
  'restores a cold connection after $first according to the probe result',
  async ({ first, expected }) => {
    const connection = connectionWithProbes([first, 'ready'])
    const settled = connection.connect().catch(() => undefined)
    await vi.runAllTimersAsync()
    await settled
    expect(connection.getState().status).toBe(expected)
  }
)

it.each([
  { outcomes: [proxyClosed, 'ready'], expected: 'connected' },
  { outcomes: [proxyClosed], expected: 'reconnection-failed' },
  { outcomes: [forwardingDenied, 'ready'], expected: 'error' },
  { outcomes: [deniedDuringHandshake, 'ready'], expected: 'connected' },
  { outcomes: [serverClosed, 'ready'], expected: 'error' }
])('finishes background reconnection in $expected', async ({ outcomes, expected }) => {
  const connection = connectionWithProbes(['ready', ...outcomes])
  await connection.connect()
  await connection.reconnect()
  await vi.runAllTimersAsync()
  expect(connection.getState().status).toBe(expected)
})

it.each([
  { result: proxyClosed, logins: 5 },
  { result: closedAfterPrompt, logins: 1 }
])('stops a first connect that keeps ending in "$result"', async ({ result, logins }) => {
  const connection = connectionWithProbes([result], true)
  const settled = connection.connect().catch(() => undefined)
  await vi.runAllTimersAsync()
  await settled
  expect(connection.getState().status).toBe('error')
  expect(spawnProbe).toHaveBeenCalledTimes(logins)
})

it('does not ask again when a reconnect closes after a prompt', async () => {
  const connection = connectionWithProbes(['ready', closedAfterPrompt], true)
  await connection.connect()
  await connection.reconnect()
  await vi.runAllTimersAsync()
  expect(connection.getState().status).toBe('error')
  expect(spawnProbe).toHaveBeenCalledTimes(2)
})
