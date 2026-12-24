import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SshConnectionState, SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { SshConnection } from './ssh-connection'

const { spawnProbe } = vi.hoisted(() => ({ spawnProbe: vi.fn() }))
vi.mock('./channels/ssh-connection-session-channels', () => ({
  spawnTrackedSystemSshChannel: spawnProbe
}))
vi.mock('../config/ssh-g-config-resolution', () => ({ resolveWithSshG: async () => null }))
const askpass = vi.hoisted((): { prompt?: () => void; unsupported?: boolean } => ({}))
vi.mock('../system-transport/system-ssh-askpass', () => ({
  createSystemSshAskpassBridge: async () =>
    askpass.unsupported
      ? null
      : {
          beginProbe: (hooks?: { onInteractionStart?: () => void }) => {
            askpass.prompt = hooks?.onInteractionStart
          },
          markConnected: () => undefined,
          wasCancelled: () => false,
          dispose: async () => undefined
        }
}))

const proxyClosed = 'Connection closed by UNKNOWN port 65535'
const proxyClosedBefore95 = `kex_exchange_identification: Connection closed by remote host\r\n${proxyClosed}`
const serverClosed = 'Connection closed by 203.0.113.8 port 22'
const channelDenied = 'channel 0: open failed: administratively prohibited: open failed'
const closedAfterPrompt = 'closed after prompt'
const forwardingDenied = `${channelDenied}\n${proxyClosed}`
const deniedDuringHandshake = `${channelDenied}\nkex_exchange_identification: Connection closed by remote host\n${proxyClosed}`

function connectionWithProbes(
  outcomes: string[],
  reuseConnections = false,
  identity: Pick<SshTarget, 'identityFile' | 'identityFileNone'> = { identityFileNone: true },
  onStateChange: (targetId: string, state: SshConnectionState) => void = () => undefined
): SshConnection {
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
      ...identity
    },
    { onStateChange, onCredentialRequest: async () => null }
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

it('stays disconnected when cancelled during the wait before a retry', async () => {
  const statuses: string[] = []
  const connection = connectionWithProbes([proxyClosed], false, undefined, (_, state) => {
    statuses.push(state.status)
  })
  const settled = connection.connect().catch(() => undefined)
  await vi.advanceTimersByTimeAsync(500)
  await connection.disconnect()
  await vi.runAllTimersAsync()
  await settled
  expect(statuses).toEqual(['connecting', 'disconnected'])
})

it('does not ask again when a reconnect closes after a prompt', async () => {
  const connection = connectionWithProbes(['ready', closedAfterPrompt], true)
  await connection.connect()
  await connection.reconnect()
  await vi.runAllTimersAsync()
  expect(connection.getState().status).toBe('error')
  expect(spawnProbe).toHaveBeenCalledTimes(2)
})

it.each([proxyClosed, proxyClosedBefore95])(
  'does not repeat a security key touch that Windows cannot report after %j',
  async (closed) => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-ssh-security-key-'))
    const identityFile = join(dir, 'id_ed25519_sk')
    writeFileSync(
      identityFile,
      'sk-ssh-ed25519@openssh.com AAAAGnNrLXNzaC1lZDI1NTE5QG9wZW5zc2guY29tAAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABHNzaDo='
    )
    vi.stubEnv('ORCA_SYSTEM_SSH_PATH', process.execPath)
    vi.useRealTimers()
    askpass.unsupported = true
    try {
      const connection = connectionWithProbes([closed], true, { identityFile })
      await expect(connection.connect()).rejects.toThrow('Connection closed by UNKNOWN port 65535')
      expect(spawnProbe).toHaveBeenCalledTimes(1)
    } finally {
      askpass.unsupported = false
      vi.unstubAllEnvs()
      rmSync(dir, { recursive: true, force: true })
    }
  }
)
