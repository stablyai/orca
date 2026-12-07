import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IPty } from 'node-pty'
import type { DisposableNativePty } from './native-pty-spawn'
import { createDaemonPtySubprocessHandle } from './subprocess-handle'
import { Session } from '../sessions/session'
import * as lifecycle from '../sessions/session-worker-lifecycle'

const originalPlatform = process.platform
const setPlatform = (value: NodeJS.Platform): void => {
  Object.defineProperty(process, 'platform', { value, configurable: true })
}
const cleanup: (() => void)[] = []
afterEach(() => {
  for (const dispose of cleanup.splice(0).toReversed()) {
    dispose()
  }
  setPlatform(originalPlatform)
  vi.restoreAllMocks()
})

// Physical I/O is synthetic; the handle, Session and lifecycle binding are real.
function fixture(extra: Record<string, unknown> = {}) {
  const exits = new Set<Parameters<IPty['onExit']>[0]>()
  const closed = new Set<() => void>()
  const proc: DisposableNativePty & { fd: unknown } = {
    pid: 999_999_999,
    cols: 80,
    rows: 24,
    process: '/bin/zsh',
    handleFlowControl: false,
    fd: 7,
    onData: () => ({ dispose() {} }),
    onExit: (listener) => {
      exits.add(listener)
      return {
        dispose: () => {
          exits.delete(listener)
        }
      }
    },
    on: (event, listener) => {
      if (event === 'close') {
        closed.add(listener)
      }
    },
    write() {},
    resize() {},
    clear() {},
    kill() {},
    pause() {},
    resume() {},
    ...extra
  }
  const handle = createDaemonPtySubprocessHandle({
    process: proc,
    shellPath: '/bin/zsh',
    spawnCwd: '/tmp',
    env: {},
    startupCommandDeliveredInShellArgs: false,
    reportsChildExitStatus: true,
    sessionId: 'lifecycle-fixture',
    startupAgentRecognition: null
  })
  cleanup.push(() => handle.dispose())
  return {
    proc,
    handle,
    exit: () => {
      for (const listener of exits) {
        listener({ exitCode: 0 })
      }
    },
    close: () => {
      for (const listener of closed) {
        listener()
      }
    }
  }
}

describe('bounded lifecycle master descriptor authority', () => {
  it('accepts only a live local macOS node-pty master', () => {
    setPlatform('darwin')
    const { proc, handle } = fixture()
    expect(handle.getMasterFd?.()).toBe(7)
    for (const fd of [-1, 1.5, Number.NaN, '7', undefined]) {
      proc.fd = fd
      expect(handle.getMasterFd?.()).toBeNull()
    }
    proc.fd = 7
    for (const platform of ['linux', 'win32'] as const) {
      setPlatform(platform)
      expect(handle.getMasterFd?.()).toBeNull()
    }
    setPlatform('darwin')
    expect(fixture({ isRustPtyHost: true }).handle.getMasterFd?.()).toBeNull()
    expect(fixture({ _writable: false }).handle.getMasterFd?.()).toBeNull()
  })

  it.each(['exit', 'close', 'dispose', 'detach'] as const)(
    'does not reuse descriptor authority after %s even if the fd number is recycled',
    (event) => {
      setPlatform('darwin')
      const value = fixture()
      expect(value.handle.getMasterFd?.()).toBe(7)
      if (event === 'dispose') {
        value.handle.dispose()
      } else if (event === 'detach') {
        value.handle.detachWithoutKilling?.()
      } else {
        value[event]()
      }
      value.proc.fd = 7
      expect(value.handle.getMasterFd?.()).toBeNull()
    }
  )

  it('retires the Session grant before handover and refuses rebinding the same incarnation', async () => {
    setPlatform('darwin')
    const { handle } = fixture()
    const session = new Session({
      sessionId: 'lifecycle-fixture',
      cols: 80,
      rows: 24,
      subprocess: handle,
      shellReadySupported: false
    })
    cleanup.push(() => session.dispose())
    let retirements = 0
    lifecycle.bind(session, () => {
      retirements++
    })
    session.detachForHandover()
    session.detachForHandover()
    expect(retirements).toBe(1)
    expect(session.getMasterFd()).toBeNull()
    expect(() => lifecycle.bind(session, () => {})).toThrow('worker_lifecycle_session_unavailable')
    await expect(lifecycle.waitForIdentity(session, new AbortController().signal)).rejects.toThrow(
      'worker_lifecycle_session_unavailable'
    )
  })
})
