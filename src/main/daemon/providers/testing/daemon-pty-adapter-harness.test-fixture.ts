import { afterEach, beforeEach, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { DaemonServer } from '../../server/daemon-server'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import type { DaemonFileLog } from '../../observability/daemon-file-log'
import type { SubprocessHandle } from '../../sessions/session-subprocess-handle'
import * as localRuntime from '../../../providers/local-pty/local-pty-runtime-spawn'

type AdapterOptions = { socketPath: string; tokenPath: string; historyPath: string }
type MockSubprocess = SubprocessHandle & { emitData: (data: string) => void }
export type RecordingMockSubprocess = MockSubprocess & { readonly writes: string[] }

export function createRecordingMockSubprocess(opts?: {
  onWrite?: (data: string, emitData: (data: string) => void) => void
}): RecordingMockSubprocess {
  let onData: ((data: string) => void) | undefined
  let onExit: ((code: number) => void) | undefined
  const writes: string[] = []
  const emitData = (data: string) => {
    onData?.(data)
  }
  return {
    pid: 999_999_999,
    writes,
    getForegroundProcess: () => null,
    write(data) {
      writes.push(data)
      opts?.onWrite?.(data, emitData)
    },
    resize() {},
    kill: () => onExit?.(0),
    terminateOwnedTree: () => 'unavailable',
    forceKill: () => onExit?.(137),
    signal() {},
    onData(callback) {
      onData = callback
    },
    onExit(callback) {
      onExit = callback
    },
    dispose() {},
    emitData
  }
}

export function mockLocalShellSpawn(
  shell: RecordingMockSubprocess,
  size: { cols: number; rows: number },
  ready?: Promise<void>
) {
  const load = vi.spyOn(localRuntime, 'loadLocalPtyRuntimeSpawn')
  load.mockResolvedValue(({ shellPath }) => ({
    shellPath,
    process: {
      ...size,
      pid: shell.pid,
      process: shellPath,
      handleFlowControl: false,
      onData(listener) {
        shell.onData(listener)
        return { dispose() {} }
      },
      onExit(listener) {
        shell.onExit((exitCode) => listener({ exitCode }))
        return { dispose() {} }
      },
      write: (data) => shell.write(data.toString()),
      resize() {},
      clear() {},
      pause() {},
      resume() {},
      kill: () => shell.kill()
    }
  }))
  if (ready) {
    const spawn = load.getMockImplementation()!
    load.mockImplementationOnce(async () => {
      await ready
      return spawn()
    })
  }
  return load
}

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
  readonly options: AdapterOptions
  readonly adapter: DaemonPtyAdapter
  readonly subprocess: MockSubprocess
} {
  let dir: string | undefined
  let server: DaemonServer | undefined
  let options: AdapterOptions
  let adapter: DaemonPtyAdapter | undefined
  let subprocess: MockSubprocess | undefined

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), tmpPrefix))
    const log: DaemonFileLog = { log: () => {}, close: () => {} }
    options = {
      socketPath: getDaemonSocketPath(dir),
      tokenPath: join(dir, 'test.token'),
      historyPath: join(dir, 'history')
    }
    server = new DaemonServer({
      socketPath: options.socketPath,
      tokenPath: options.tokenPath,
      log,
      spawnSubprocess: () => {
        subprocess = createMockSubprocess()
        return subprocess
      }
    })
    await server.start()
    adapter = new DaemonPtyAdapter(options)
  })

  afterEach(async () => {
    adapter?.dispose()
    await server?.shutdown()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  return {
    get options() {
      return options
    },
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
