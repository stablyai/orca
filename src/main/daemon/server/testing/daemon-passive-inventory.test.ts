import '../../pty-subprocess/testing/mock-descendant-sweep'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DaemonServer } from '../daemon-server'
import { DaemonClient } from '../../transport/client/daemon-client'
import { DaemonPtyAdapter } from '../../providers/adapter/daemon-pty-adapter'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import type { SubprocessHandle } from '../../sessions/session-subprocess-handle'

let cleanup: (() => Promise<void>) | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  await cleanup?.()
  cleanup = undefined
})

async function makeFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'inventory-fence-'))
  const socketPath = getDaemonSocketPath(dir)
  const tokenPath = join(dir, 'token')
  const exits = new Map<string, (code: number) => void>()
  const server = new DaemonServer({
    socketPath,
    tokenPath,
    hostTerminalLedgerDir: join(dir, 'ledger'),
    spawnSubprocess: ({ sessionId }): SubprocessHandle => ({
      pid: 44447,
      getForegroundProcess: () => null,
      write() {},
      resize() {},
      signal() {},
      onData() {},
      dispose() {},
      kill: () => exits.get(sessionId)?.(0),
      forceKill: () => exits.get(sessionId)?.(137),
      terminateOwnedTree: () => 'unavailable',
      onExit: (callback) => {
        exits.set(sessionId, callback)
      }
    })
  })
  await server.start()
  const owner = new DaemonClient({ socketPath, tokenPath })
  const observer = new DaemonPtyAdapter({ socketPath, tokenPath })
  cleanup = async () => {
    observer.dispose()
    owner.disconnect()
    await server.shutdown()
    rmSync(dir, { recursive: true, force: true })
  }
  await owner.ensureConnected()
  const spawn = async (id: string, detach: boolean) => {
    await owner.request('createOrAttach', { sessionId: id, cols: 80, rows: 24 })
    if (detach) {
      await owner.request('detach', { sessionId: id })
    }
  }
  const exit = (id: string) => {
    const callback = exits.get(id)
    if (!callback) {
      throw new Error('Missing fixture PTY')
    }
    callback(0)
  }
  return { server, observer, owner, spawn, exit }
}

describe('passive inventory lifetime evidence', () => {
  it('retires only the exited incarnation even without an attached reader', async () => {
    const { observer, spawn, exit } = await makeFixture()
    await spawn('retained', true)
    await observer.listSessions()
    const cancel = new AbortController()
    const first = observer.observeConnectedSessions(cancel.signal)
    const second = observer.observeConnectedSessions(new AbortController().signal)
    const [old] = await first.sessions
    await second.sessions
    expect(observer.getActiveSessionIds()).toEqual([])
    expect(second.isCurrent(old)).toBe(true)
    cancel.abort()
    expect(first.isCurrent(old)).toBe(false)
    exit('retained')
    await vi.waitFor(() => expect(second.isCurrent(old)).toBe(false))
    second.dispose()
    await spawn('retained', true)
    const replacement = observer.observeConnectedSessions(new AbortController().signal)
    try {
      const [fresh] = await replacement.sessions
      expect(fresh.incarnationId).not.toBe(old.incarnationId)
      expect(replacement.isCurrent(fresh)).toBe(true)
    } finally {
      replacement.dispose()
    }
  })

  it('rejects an exit emitted while the daemon prepares its reply', async () => {
    const { server, observer, spawn, exit } = await makeFixture()
    await spawn('attached', false)
    await observer.listSessions()
    const list = server.host.listSessions.bind(server.host)
    vi.spyOn(server.host, 'listSessions').mockImplementationOnce((ids) => {
      const rows = list(ids)
      exit('attached')
      return rows
    })
    const read = observer.observeConnectedSessions(new AbortController().signal)
    try {
      expect(read.isCurrent((await read.sessions)[0])).toBe(false)
    } finally {
      read.dispose()
    }
  })
})

it('does not fan passive exit events out to unregistered or stopped watches', async () => {
  const { owner, spawn, exit } = await makeFixture()
  const frames: unknown[] = []
  const off = owner.onEvent((event) => frames.push(event))
  try {
    const watch = (id: string) =>
      owner.request<{ exitWatchId?: string }>('listSessions', { exitWatchId: id })
    await spawn('one', true)
    expect((await watch('first')).exitWatchId).toBe('first')
    expect((await watch('second')).exitWatchId).toBe('second')
    await owner.request('stopInventoryExitWatch', { watchId: 'first' })
    exit('one')
    await owner.request('listSessions', undefined)
    expect(frames).toEqual([
      expect.objectContaining({
        type: 'inventorySessionExit',
        sessionId: 'one',
        watchIds: ['second']
      })
    ])
    await owner.request('stopInventoryExitWatch', { watchId: 'second' })
    await spawn('two', true)
    exit('two')
    await owner.request('listSessions', undefined)
    expect(frames).toHaveLength(1)
  } finally {
    off()
  }
})
