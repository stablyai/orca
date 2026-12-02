import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { spawnSuspendedChildInJob } from './windows-job-suspended-child'
import type { WindowsJobObjectApi } from './windows-job-object'
import { spawnManagedProviderProcess } from '../provider-process/managed-provider-process'
import { ProviderRelay } from '../daemon/provider-relay/provider-relay'

const tempDirs: string[] = []
const servers: Server[] = []
const serverSockets: Socket[] = []

afterEach(async () => {
  for (const sock of serverSockets.splice(0)) {
    sock.destroy()
  }
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve())
        })
    )
  )
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function listenPipe(path: string): Promise<Server> {
  const server = createServer((socket) => {
    serverSockets.push(socket)
    socket.on('error', () => {})
  })
  servers.push(server)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(path, () => resolve())
  })
  return server
}

describe('SuspendedJobChild stderr net.Socket error listener', () => {
  it('keeps an error listener on stderr while a Windows relayed agent is running', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-win-stderr-'))
    tempDirs.push(dir)
    const pipePrefix =
      process.platform === 'win32'
        ? `\\\\.\\pipe\\orca-win-stderr-${process.pid}-${randomUUID()}`
        : join(dir, 'agent')
    await Promise.all([
      listenPipe(`${pipePrefix}-0`),
      listenPipe(`${pipePrefix}-1`),
      listenPipe(`${pipePrefix}-2`)
    ])

    let resumed = false
    const fakeApi: WindowsJobObjectApi = {
      createKillOnCloseJob: () => ({}),
      assignProcessToJob: () => true,
      isProcessInJob: () => true,
      terminateJob: () => true,
      releaseJob: () => true,
      spawnSuspendedInJob: () => ({
        ok: true,
        pid: 5150,
        process: {},
        brokeAway: true,
        assigned: true
      }),
      resumeSpawned: () => {
        resumed = true
        return true
      },
      terminateSpawned: () => true
    }

    const suspended = spawnSuspendedChildInJob(
      fakeApi,
      {},
      { program: 'codex', args: [], cwd: dir, env: {}, stdio: ['pipe', 'pipe', 'pipe'] },
      pipePrefix
    )
    expect(suspended).not.toBeNull()
    if (!suspended) {
      return
    }

    const managed = spawnManagedProviderProcess(
      { command: 'codex', args: [], cwd: dir, env: {} },
      {
        site: 'daemon-provider-relay',
        allowHost: false,
        platform: 'win32',
        inheritedEnv: {},
        spawnImpl: () => suspended.child
      }
    )

    const relay = new ProviderRelay({
      relayId: 'r-win-stderr-1',
      chatKey: 'chat-win-stderr',
      agent: 'codex-app-server',
      managed,
      spoolPath: join(dir, 'r-win-stderr-1.ndjson'),
      onSettled: () => {},
      onDetached: () => {},
      onIdleUnread: () => {}
    })

    if (!resumed) {
      await once(suspended.child, 'spawn')
    }

    // All three sockets are now connected and the child is live.
    expect(resumed).toBe(true)
    expect(managed.child.stdin.listenerCount('error')).toBeGreaterThan(0)
    expect(managed.child.stdout.listenerCount('error')).toBeGreaterThan(0)

    const stderrErrorListeners = managed.child.stderr.listenerCount('error')
    let emittedErrorThrew: unknown = null
    try {
      managed.child.stderr.emit(
        'error',
        Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
      )
    } catch (error) {
      emittedErrorThrew = error
    } finally {
      await relay.dispose()
    }

    expect({
      stderrErrorListeners,
      emittedErrorCode:
        typeof emittedErrorThrew === 'object' &&
        emittedErrorThrew !== null &&
        'code' in emittedErrorThrew
          ? emittedErrorThrew.code
          : null
    }).toEqual({
      stderrErrorListeners: expect.any(Number),
      emittedErrorCode: null
    })
    expect(stderrErrorListeners).toBeGreaterThan(0)
  })
})
