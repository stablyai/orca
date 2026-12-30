import { generateKeyPairSync } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server as AgentServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentProtocol, Server, utils, type Connection, type ParsedKey } from 'ssh2'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SshConnectionStatus } from '#shared/remote-runtime/ssh/ssh-types'
import { SshConnectionManager } from '../connection/ssh-connection-manager'
import { clearSshCredentialDeclined } from './ssh-credential-decline'

vi.mock(import('../config/ssh-g-config-resolution'), async (importOriginal) => ({
  ...(await importOriginal()),
  resolveWithSshG: async () => null
}))

function generatePrivateKey(): string {
  return generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  }).privateKey
}

let home: string
let agent: AgentServer
let agentAnswers: boolean
let signRequests: number
let openSignSockets: number
let server: Server
let hostConnections: Connection[]
let dropNextLogin: boolean
let events: EventEmitter
let manager: SshConnectionManager
let target: Parameters<SshConnectionManager['connect']>[0]

function parseUserKey(): ParsedKey {
  const key = utils.parseKey(generatePrivateKey())
  if (key instanceof Error) {
    throw key
  }
  return key
}

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'orca-agent-'))
  const agentPath =
    process.platform === 'win32'
      ? `\\\\.\\pipe\\orca-agent-${process.pid}-${Date.now()}`
      : join(home, 'agent.sock')
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  vi.stubEnv('SSH_AUTH_SOCK', agentPath)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })

  events = new EventEmitter()
  agentAnswers = true
  signRequests = 0
  openSignSockets = 0
  const userKey = parseUserKey()
  agent = createServer((socket) => {
    const protocol = new AgentProtocol(false)
    protocol.on('identities', (request) => protocol.getIdentitiesReply(request, [userKey]))
    protocol.on('sign', (request, _key, data, options) => {
      signRequests += 1
      openSignSockets += 1
      socket.once('close', () => {
        openSignSockets -= 1
        events.emit('agent-hung-up')
      })
      if (agentAnswers) {
        protocol.signReply(request, userKey.sign(data, options.hash))
      }
      events.emit('sign')
    })
    socket.on('error', () => {})
    socket.pipe(protocol).pipe(socket)
  }).listen(agentPath)
  await once(agent, 'listening')

  hostConnections = []
  dropNextLogin = false
  server = new Server({ hostKeys: [generatePrivateKey()] }, (client) => {
    hostConnections.push(client)
    client.on('error', () => {})
    client.on('authentication', (context) => {
      if (dropNextLogin) {
        dropNextLogin = false
        client.end()
      } else if (context.method === 'publickey') {
        context.accept()
      } else {
        context.reject(['publickey'])
      }
    })
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Expected a TCP address')
  }
  target = {
    id: 'agent-target',
    label: 'host',
    host: '127.0.0.1',
    port: address.port,
    username: 'user'
  }
  manager = new SshConnectionManager({
    onStateChange: (_targetId, state) => events.emit(state.status)
  })
})

afterEach(async () => {
  await manager.disconnectAll()
  clearSshCredentialDeclined(target.id)
  server.close()
  agent.close()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

function status(): SshConnectionStatus | undefined {
  return manager.getState(target.id)?.status
}

async function dropHostConnection(): Promise<void> {
  const client = hostConnections.at(-1)
  if (!client) {
    throw new Error('No host connection to drop')
  }
  const closed = once(client, 'close')
  client.end()
  await closed
}

async function dropAndRedial(outcome: string): Promise<void> {
  const reconnecting = once(events, 'reconnecting')
  await dropHostConnection()
  await reconnecting
  const reached = once(events, outcome)
  await vi.advanceTimersByTimeAsync(1_000)
  await reached
}

it('asks an agent nobody answers for one signature until the user reconnects', async () => {
  await manager.connect(target)
  agentAnswers = false
  await dropAndRedial('sign')
  expect(signRequests).toBe(2)

  // Past the plain handshake timeout, with the network coming and going and the host hanging up.
  await dropHostConnection()
  for (let networkReturn = 0; networkReturn < 5; networkReturn++) {
    await vi.advanceTimersByTimeAsync(20_000)
    expect(manager.retryStalledReconnects()).toEqual([])
    await manager.reconnect(target.id)
  }
  expect(status()).toBe('connecting')

  const hungUp = once(events, 'agent-hung-up')
  await vi.advanceTimersByTimeAsync(25_000)
  await hungUp
  expect(status()).toBe('auth-failed')
  expect(openSignSockets).toBe(0)

  await vi.advanceTimersByTimeAsync(600_000)
  expect(manager.retryStalledReconnects()).toEqual([])
  await manager.reconnect(target.id)
  await expect(manager.connect(target)).rejects.toThrow('Reconnect to sign in again.')
  expect(signRequests).toBe(2)

  agentAnswers = true
  clearSshCredentialDeclined(target.id)
  await manager.connect(target)
  expect(status()).toBe('connected')
  expect(signRequests).toBe(3)
})

it('hangs up on the agent when the user disconnects', async () => {
  agentAnswers = false
  const signing = once(events, 'sign')
  const connecting = manager.connect(target)
  const refused = expect(connecting).rejects.toThrow('cancelled')
  await signing
  await dropHostConnection()
  const hungUp = once(events, 'agent-hung-up')
  await manager.disconnect(target.id)
  await Promise.all([hungUp, refused])
  expect(openSignSockets).toBe(0)
})

it('still redials by itself after a drop before signing', async () => {
  await manager.connect(target)
  dropNextLogin = true
  await dropAndRedial('reconnecting')
  expect(signRequests).toBe(1)

  const connected = once(events, 'connected')
  await vi.advanceTimersByTimeAsync(2_000)
  await connected
  expect(signRequests).toBe(2)
})
