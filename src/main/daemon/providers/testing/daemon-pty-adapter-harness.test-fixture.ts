import { afterEach, beforeEach, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { DaemonServer } from '../../server/daemon-server'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import type { DaemonFileLog } from '../../observability/daemon-file-log'
import type { SubprocessHandle } from '../../sessions/session-subprocess-handle'

type MockSubprocess = SubprocessHandle & { emitData: (data: string) => void }

function createMockSubprocess(): MockSubprocess {
  let onData: ((data: string) => void) | undefined
  let onExit: ((code: number) => void) | undefined
  return {
    pid: 4242,
    getForegroundProcess: vi.fn(() => null),
    write: vi.fn(),
    resize: vi.fn(),
    kill: vi.fn(() => setTimeout(() => onExit?.(0), 1)),
    terminateOwnedTree: () => 'unavailable' as const,
    forceKill: vi.fn(() => onExit?.(137)),
    signal: vi.fn(),
    onData(callback) {
      onData = callback
    },
    onExit(callback) {
      onExit = callback
    },
    dispose: vi.fn(),
    emitData(data) {
      onData?.(data)
    }
  }
}

// Callers import pty-subprocess/testing/mock-descendant-sweep first so mock PIDs never get signaled.
export function registerDaemonPtyAdapterHarness(tmpPrefix: string): {
  readonly adapter: DaemonPtyAdapter
  readonly subprocess: MockSubprocess
} {
  let dir: string | undefined
  let server: DaemonServer | undefined
  let adapter: DaemonPtyAdapter | undefined
  let subprocess: MockSubprocess | undefined

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), tmpPrefix))
    const log: DaemonFileLog = { log: () => {}, close: () => {} }
    server = new DaemonServer({
      socketPath: getDaemonSocketPath(dir),
      tokenPath: join(dir, 'test.token'),
      log,
      spawnSubprocess: () => {
        subprocess = createMockSubprocess()
        return subprocess
      }
    })
    await server.start()
    adapter = new DaemonPtyAdapter({
      socketPath: getDaemonSocketPath(dir),
      tokenPath: join(dir, 'test.token'),
      historyPath: join(dir, 'history')
    })
  })

  afterEach(async () => {
    adapter?.dispose()
    await server?.shutdown()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  return {
    get adapter() {
      if (!adapter) {
        throw new Error('daemon adapter harness used outside a test')
      }
      return adapter
    },
    get subprocess() {
      if (!subprocess) {
        throw new Error('no subprocess spawned yet')
      }
      return subprocess
    }
  }
}
