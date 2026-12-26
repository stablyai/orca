import { afterEach, describe, expect, it, vi } from 'vitest'
import { ghExecFileAsync } from './gh-exec-file'
import { glabExecFileAsync } from './glab-exec-file'
import {
  WSL_CLI_DISTRO_CAP,
  WSL_CLI_MIN_LAUNCH_BUDGET_MS,
  withWslCliDistroSlot
} from './wsl-cli-distro-gate'

const mocks = vi.hoisted(() => ({
  resolveCommand: vi.fn(),
  execFileCaptureToTermination: vi.fn()
}))

vi.mock('../host-routing/wsl-command-resolution', () => ({
  resolveCommand: mocks.resolveCommand,
  resolveCommandAsync: async (...args: unknown[]) => mocks.resolveCommand(...args),
  withWslPreparation: vi.fn((cmd) => cmd)
}))

vi.mock('../process-capture/exec-file-capture', () => ({
  execFileCaptureToTermination: mocks.execFileCaptureToTermination
}))

let distroSeq = 0
// Each test gets its own distro so a failed test cannot leave a slot held for the next one.
const freshDistro = () => ({ binary: 'wsl.exe', wsl: { distro: `Fedora-${distroSeq++}` } })

type Running = { distro: string | null; finish: () => void }

function trackChildren(): { running: Running[]; peak: Map<string | null, number> } {
  const running: Running[] = []
  const peak = new Map<string | null, number>()
  mocks.resolveCommand.mockImplementation(
    (command: string, args: string[], cwd?: string, wslDistro?: string) => ({
      binary: wslDistro ? 'wsl.exe' : command,
      command,
      args,
      cwd,
      wsl: wslDistro ? { distro: wslDistro, linuxPath: '/repo' } : null,
      wslMode: wslDistro ? 'non-login-shell' : null
    })
  )
  mocks.execFileCaptureToTermination.mockImplementation(
    (_binary: string, args: string[]) =>
      new Promise((resolve) => {
        const distro = args.at(-1) ?? null
        const entry: Running = {
          distro,
          finish: () => {
            running.splice(running.indexOf(entry), 1)
            resolve({ stdout: 'ok', stderr: '' })
          }
        }
        running.push(entry)
        const active = running.filter((r) => r.distro === distro).length
        peak.set(distro, Math.max(peak.get(distro) ?? 0, active))
      })
  )
  return { running, peak }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) {
    await Promise.resolve()
  }
}

afterEach(() => {
  vi.clearAllMocks()
})

describe('bridge gh/glab per-distro cap', () => {
  it('never runs more than the cap of bridge gh/glab children for one distro', async () => {
    const { running, peak } = trackChildren()
    const calls = Array.from({ length: 6 }, (_, i) =>
      (i % 2 ? glabExecFileAsync : ghExecFileAsync)(['api', 'Ubuntu'], {
        cwd: '\\\\wsl.localhost\\Ubuntu\\repo',
        wslDistro: 'Ubuntu'
      })
    )
    await settle()
    expect(running).toHaveLength(WSL_CLI_DISTRO_CAP)
    while (running.length > 0) {
      running[0].finish()
      await settle()
    }
    await Promise.all(calls)
    expect(mocks.execFileCaptureToTermination).toHaveBeenCalledTimes(6)
    expect(peak.get('Ubuntu')).toBe(WSL_CLI_DISTRO_CAP)
  })

  it('keeps every slot usable after a queued waiter is aborted', async () => {
    const FEDORA = freshDistro()
    const holders = Array.from({ length: WSL_CLI_DISTRO_CAP }, () => Promise.withResolvers<void>())
    const held = holders.map((h) =>
      withWslCliDistroSlot(FEDORA, { timeoutMs: 60_000 }, () => h.promise)
    )
    const controller = new AbortController()
    const aborted = withWslCliDistroSlot(
      FEDORA,
      { timeoutMs: 60_000, signal: controller.signal },
      async () => 'never'
    )
    controller.abort()
    await expect(aborted).rejects.toMatchObject({ name: 'AbortError' })
    // Two more queue behind the holders; each released slot must admit one of them.
    const started: string[] = []
    const gates = ['a', 'b'].map(() => Promise.withResolvers<void>())
    const queued = ['a', 'b'].map((id, i) =>
      withWslCliDistroSlot(FEDORA, { timeoutMs: 60_000 }, () => {
        started.push(id)
        return gates[i].promise
      })
    )
    holders[0].resolve()
    await held[0]
    await settle()
    // The aborted waiter must not swallow the released slot.
    expect(started).toEqual(['a'])
    holders[1].resolve()
    await held[1]
    await settle()
    expect(started).toEqual(['a', 'b'])
    for (const g of gates) {
      g.resolve()
    }
    await Promise.all(queued)
  })

  it('rejects a waiter admitted with too little deadline left and passes the slot on', async () => {
    const FEDORA = freshDistro()
    vi.useFakeTimers()
    try {
      const holders = Array.from({ length: WSL_CLI_DISTRO_CAP }, () =>
        Promise.withResolvers<void>()
      )
      const held = holders.map((h) =>
        withWslCliDistroSlot(FEDORA, { timeoutMs: 60_000 }, () => h.promise)
      )
      const launched: string[] = []
      const short = withWslCliDistroSlot(FEDORA, { timeoutMs: 10_000, urgent: true }, async () => {
        launched.push('short')
      })
      const shortResult = expect(short).rejects.toThrow(
        "wsl.exe didn't start: WSL is busy. Try again."
      )
      const next = withWslCliDistroSlot(FEDORA, { timeoutMs: 60_000 }, async () => {
        launched.push('next')
      })
      // Admitted with 1s of its 10s left: below the launch budget, so no wsl.exe starts.
      await vi.advanceTimersByTimeAsync(10_000 - WSL_CLI_MIN_LAUNCH_BUDGET_MS + 500)
      holders[0].resolve()
      await held[0]
      await shortResult
      await next
      expect(launched).toEqual(['next'])
      holders[1].resolve()
      await held[1]
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps queued writes first-in, first-out ahead of reads', async () => {
    const FEDORA = freshDistro()
    const holders = Array.from({ length: WSL_CLI_DISTRO_CAP }, () => Promise.withResolvers<void>())
    const held = holders.map((h) =>
      withWslCliDistroSlot(FEDORA, { timeoutMs: 60_000 }, () => h.promise)
    )
    const order: string[] = []
    const queue = (id: string, urgent: boolean) =>
      withWslCliDistroSlot(FEDORA, { timeoutMs: 60_000, urgent }, async () => {
        order.push(id)
      })
    const calls = [queue('read', false), queue('write-1', true), queue('write-2', true)]
    for (const h of holders) {
      h.resolve()
    }
    await Promise.all([...held, ...calls])
    expect(order).toEqual(['write-1', 'write-2', 'read'])
  })
})
