import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HeadlessEmulator } from '../emulation/headless-emulator'
import { SessionShellReadyBarrier } from './session-shell-ready-barrier'
import type { SubprocessHandle } from './session-subprocess-handle'

const READY = '\x1b]777;orca-shell-ready\x07'

let scratch: string
let file: string

function createBarrier() {
  const writes: string[] = []
  // No slave path: the reader check cannot tell who owns the terminal, so it types as Orca always did.
  const subprocess: SubprocessHandle = {
    pid: 4242,
    shellPath: '/bin/zsh',
    getForegroundProcess: () => null,
    write: (data) => {
      writes.push(data)
    },
    resize: () => {},
    kill: () => {},
    forceKill: () => {},
    terminateOwnedTree: () => 'unavailable',
    signal: () => {},
    onData: () => {},
    onExit: () => {},
    dispose: () => {}
  }
  const barrier = new SessionShellReadyBarrier({
    sessionId: 'session-1',
    subprocess,
    responderParser: new HeadlessEmulator({ cols: 80, rows: 24 }).responderParser,
    shellReadySupported: true,
    shellReadyTimeoutMs: 1_000,
    installDeviceAttributesFilter: () => {},
    releaseDeviceAttributesFilter: () => {},
    acceptStartupIngress: () => {}
  })
  return { barrier, writes }
}

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'orca-handoff-'))
  file = join(scratch, 'command.sh')
  writeFileSync(file, 'claude')
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  rmSync(scratch, { recursive: true, force: true })
})

describe('a startup command is sent exactly once, never after exit', () => {
  it('types an unclaimed command once', async () => {
    const { barrier, writes } = createBarrier()
    barrier.setHandoff(file, () => 'claude\r')
    expect(barrier.hasQueuedInput).toBe(true)

    await vi.advanceTimersByTimeAsync(1_000)
    await vi.waitFor(() => expect(writes).toEqual(['claude\r']))
    expect(barrier.hasQueuedInput).toBe(false)
  })

  it('types nothing once the shell took the file', async () => {
    const { barrier, writes } = createBarrier()
    barrier.setHandoff(file, () => 'claude\r')
    rmSync(file)

    await vi.advanceTimersByTimeAsync(5_000)
    await vi.waitFor(() => expect(barrier.hasQueuedInput).toBe(false))

    expect(writes).toEqual([])
  })

  it('types nothing once the shell reported its prompt', async () => {
    const { barrier, writes } = createBarrier()
    barrier.setHandoff(file, () => 'claude\r')
    barrier.ingestSubprocessData(READY)

    await vi.advanceTimersByTimeAsync(5_000)

    expect(writes).toEqual([])
  })

  it.each(['handed over', 'queued'])(
    'drops a %s command when the shell exits mid-check',
    async (kind) => {
      const { barrier, writes } = createBarrier()
      if (kind === 'queued') {
        barrier.tryEnqueue('claude\r')
      } else {
        barrier.setHandoff(file, () => 'claude\r')
      }
      vi.advanceTimersByTime(1_000)
      barrier.clearPendingWrites()

      await vi.advanceTimersByTimeAsync(5_000)

      expect(writes).toEqual([])
    }
  )
})
