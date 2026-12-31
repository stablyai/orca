import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { isDaemonGoneError } from '../endpoint/identity/daemon-endpoint-errors'
import { cleanupDaemonForProtocol } from '../launch/daemon-protocol-cleanup'
import { getDaemonPidPath, getDaemonSocketPath, getDaemonTokenPath } from '../launch/daemon-spawner'
import { verifyRestartPrimary } from '../providers/lifecycle/daemon-provider-deferred-restart'
import { answerDaemonControlRequest } from '../server/daemon-control-request'
import { retryableHelloRefusal } from '../server/daemon-hello-fence'
import { sendDaemonHello } from '../transport/client/daemon-client-hello-handshake'
import { DaemonPendingRequests } from '../transport/client/daemon-client-pending-requests'
import {
  DaemonConnectionError,
  DaemonConnectTimeoutError,
  readDaemonConnectionErrorCode
} from './daemon-connection-error'
import { PROTOCOL_VERSION } from './daemon-protocol-version'

const UNAVAILABLE = 'Daemon temporarily unavailable; reconnect'
const REFUSALS = [
  ['daemon_unavailable', UNAVAILABLE],
  ['endpoint_lost', 'Daemon no longer owns its endpoint; reconnect']
] as const

async function daemonReply(error: Error): Promise<object> {
  const socket = new Socket()
  const write = vi.spyOn(socket, 'write').mockReturnValue(true)
  await answerDaemonControlRequest(
    socket,
    { id: '1', type: 'listSessions' },
    () => Promise.reject(error),
    () => {}
  )
  return JSON.parse(String(write.mock.calls[0][0]))
}

function appError(reply: object): Promise<unknown> {
  const pending = new DaemonPendingRequests()
  return new Promise((reject) => {
    pending.add('1', { resolve: () => {}, reject, cancelDeadline: () => {} })
    pending.settle(JSON.parse(JSON.stringify(reply)))
  })
}

function helloError(line: string): Promise<unknown> {
  const socket = new Socket()
  vi.spyOn(socket, 'write').mockReturnValue(true)
  const hello = sendDaemonHello({
    socket,
    token: 't',
    role: 'control',
    timeoutMs: 1000,
    protocolVersion: 1,
    clientId: 'c'
  })
  socket.emit('data', Buffer.from(line))
  return hello.catch((error: unknown) => error)
}

// A misread refusal leaves the app without a daemon, or starts a second one beside a working one.
it.each(REFUSALS)('reads %s from released and current daemons', async (code, sentence) => {
  const current = await daemonReply(new DaemonConnectionError(code))
  expect(current).toEqual({ id: '1', ok: false, error: sentence, connectionErrorCode: code })

  for (const reply of [current, { id: '1', ok: false, error: sentence }]) {
    const error = await appError(reply)
    expect(readDaemonConnectionErrorCode(error)).toBe(code)
    expect(isDaemonGoneError(error)).toBe(true)
    expect(error).toMatchObject({ name: 'DaemonProtocolError', message: sentence })
  }
})

it('reads a refused hello from released and current daemons', async () => {
  const released = `${JSON.stringify({ type: 'hello', ok: false, error: UNAVAILABLE, retryable: true })}\n`
  expect(JSON.parse(retryableHelloRefusal())).toMatchObject(JSON.parse(released))
  for (const line of [retryableHelloRefusal(), released]) {
    expect(isDaemonGoneError(await helloError(line))).toBe(true)
  }
})

it('keeps the running daemon after any other error reply', async () => {
  for (const message of ['Session not found: s', 'Unknown request type: x', `${UNAVAILABLE}.`]) {
    expect(isDaemonGoneError(await appError(await daemonReply(new Error(message))))).toBe(false)
  }
})

// On Windows a hung daemon's busy pipe times out; without a respawn the app never recovers from it.
it('replaces a daemon that accepts no connection, not one that replies with a timeout', async () => {
  expect(isDaemonGoneError(new DaemonConnectTimeoutError())).toBe(true)
  const reply = await daemonReply(new DaemonConnectionError('connect_timeout'))
  expect(isDaemonGoneError(await appError(reply))).toBe(false)
})

// Only a daemon that never answered may be stopped by pid; this one did answer.
it('does not treat a refusal that mentions a timeout as a hung daemon', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-refusal-'))
  const refusal = `${JSON.stringify({ type: 'hello', ok: false, error: 'Hello response timed out' })}\n`
  const server = createServer((socket) => {
    socket.on('error', () => {})
    socket.once('data', () => socket.end(refusal))
  })
  const owner = { pid: process.pid, startedAtMs: 1, launchNonce: 'own' }
  try {
    await writeFile(getDaemonTokenPath(dir), 'token')
    await writeFile(getDaemonPidPath(dir), JSON.stringify(owner))
    await once(server.listen(getDaemonSocketPath(dir)), 'listening')
    await expect(verifyRestartPrimary(dir, owner, false, 'own')).rejects.toThrow(
      'Hello response timed out'
    )
    await expect(
      cleanupDaemonForProtocol(dir, PROTOCOL_VERSION, owner, { ownedLaunchNonce: 'own' })
    ).rejects.toThrow('the expected daemon could not be verified')
  } finally {
    server.close()
    await rm(dir, { recursive: true, force: true })
  }
})
