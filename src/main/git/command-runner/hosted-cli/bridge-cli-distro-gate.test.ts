import { afterEach, describe, expect, it, vi } from 'vitest'
import { ghExecFileAsync } from './gh-exec-file'
import { glabExecFileAsync } from './glab-exec-file'
import {
  BRIDGE_CLI_DISTRO_CAP,
  BRIDGE_CLI_MIN_LAUNCH_BUDGET_MS,
  withBridgeCliDistroSlot
} from './bridge-cli-distro-gate'

const mocks = vi.hoisted(() => ({
  resolveCommand: vi.fn(),
  execFileCaptureToTermination: vi.fn()
}))

vi.mock('../host-routing/wsl-command-resolution', () => ({
  resolveCommand: mocks.resolveCommand,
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
    expect(running).toHaveLength(BRIDGE_CLI_DISTRO_CAP)
    while (running.length > 0) {
      running[0].finish()
      await settle()
    }
    await Promise.all(calls)
    expect(mocks.execFileCaptureToTermination).toHaveBeenCalledTimes(6)
    expect(peak.get('Ubuntu')).toBe(BRIDGE_CLI_DISTRO_CAP)
  })

  it('does not block other distros or non-WSL calls behind a saturated distro', async () => {
    const { running } = trackChildren()
    for (let i = 0; i < BRIDGE_CLI_DISTRO_CAP + 1; i++) {
      void ghExecFileAsync(['api', 'Ubuntu'], { wslDistro: 'Ubuntu' })
    }
    const other = ghExecFileAsync(['api', 'Debian'], { wslDistro: 'Debian' })
    const native = Array.from({ length: 4 }, () => ghExecFileAsync(['api', 'native'], {}))
    await settle()
    expect(running.filter((r) => r.distro === 'Ubuntu')).toHaveLength(BRIDGE_CLI_DISTRO_CAP)
    expect(running.filter((r) => r.distro === 'Debian')).toHaveLength(1)
    expect(running.filter((r) => r.distro === 'native')).toHaveLength(4)
    for (const r of running.filter((entry) => entry.distro !== 'Ubuntu')) {
      r.finish()
    }
    await expect(other).resolves.toMatchObject({ stdout: 'ok' })
    await expect(Promise.all(native)).resolves.toHaveLength(4)
    while (running.length > 0) {
      running[0].finish()
      await settle()
    }
  })

  it('drops an aborted waiter without spawning it', async () => {
    const { running } = trackChildren()
    for (let i = 0; i < BRIDGE_CLI_DISTRO_CAP; i++) {
      void ghExecFileAsync(['api', 'Arch'], { wslDistro: 'Arch' })
    }
    const controller = new AbortController()
    const waiting = ghExecFileAsync(['api', 'Arch'], {
      wslDistro: 'Arch',
      signal: controller.signal
    })
    await settle()
    controller.abort()
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' })
    while (running.length > 0) {
      running[0].finish()
      await settle()
    }
    expect(mocks.execFileCaptureToTermination).toHaveBeenCalledTimes(BRIDGE_CLI_DISTRO_CAP)
  })

  it('frees the slot when the bridge call rejects', async () => {
    const FEDORA = freshDistro()
    const fail = () => Promise.reject(new Error('boom'))
    for (let i = 0; i < BRIDGE_CLI_DISTRO_CAP; i++) {
      await expect(withBridgeCliDistroSlot(FEDORA, { timeoutMs: 1_000 }, fail)).rejects.toThrow(
        'boom'
      )
    }
    const run = vi.fn(async () => 'ran')
    await expect(withBridgeCliDistroSlot(FEDORA, { timeoutMs: 1_000 }, run)).resolves.toBe('ran')
  })

  it('keeps every slot usable after a queued waiter is aborted', async () => {
    const FEDORA = freshDistro()
    const holders = Array.from({ length: BRIDGE_CLI_DISTRO_CAP }, () =>
      Promise.withResolvers<void>()
    )
    const held = holders.map((h) =>
      withBridgeCliDistroSlot(FEDORA, { timeoutMs: 60_000 }, () => h.promise)
    )
    const controller = new AbortController()
    const aborted = withBridgeCliDistroSlot(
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
      withBridgeCliDistroSlot(FEDORA, { timeoutMs: 60_000 }, () => {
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

  it('counts queue time toward the deadline and times out with the deadline error', async () => {
    const FEDORA = freshDistro()
    vi.useFakeTimers()
    try {
      const holders = Array.from({ length: BRIDGE_CLI_DISTRO_CAP }, () =>
        Promise.withResolvers<void>()
      )
      const held = holders.map((h) =>
        withBridgeCliDistroSlot(FEDORA, { timeoutMs: 60_000 }, () => h.promise)
      )
      const remaining: number[] = []
      const late = withBridgeCliDistroSlot(
        FEDORA,
        { timeoutMs: 30_000, urgent: true },
        async (ms) => {
          remaining.push(ms)
        }
      )
      const stuck = withBridgeCliDistroSlot(
        FEDORA,
        { timeoutMs: 5_000, urgent: true },
        async () => 'never'
      )
      const stuckResult = expect(stuck).rejects.toThrow(
        "wsl.exe didn't start: WSL is busy. Try again."
      )
      await vi.advanceTimersByTimeAsync(5_000)
      await stuckResult
      await vi.advanceTimersByTimeAsync(5_000)
      holders[0].resolve()
      await held[0]
      await vi.advanceTimersByTimeAsync(0)
      expect(remaining).toEqual([20_000])
      holders[1].resolve()
      await Promise.all([held[1], late])
    } finally {
      vi.useRealTimers()
    }
  })

  it('rejects a waiter admitted with too little deadline left and passes the slot on', async () => {
    const FEDORA = freshDistro()
    vi.useFakeTimers()
    try {
      const holders = Array.from({ length: BRIDGE_CLI_DISTRO_CAP }, () =>
        Promise.withResolvers<void>()
      )
      const held = holders.map((h) =>
        withBridgeCliDistroSlot(FEDORA, { timeoutMs: 60_000 }, () => h.promise)
      )
      const launched: string[] = []
      const short = withBridgeCliDistroSlot(
        FEDORA,
        { timeoutMs: 10_000, urgent: true },
        async () => {
          launched.push('short')
        }
      )
      const shortResult = expect(short).rejects.toThrow(
        "wsl.exe didn't start: WSL is busy. Try again."
      )
      const next = withBridgeCliDistroSlot(FEDORA, { timeoutMs: 60_000 }, async () => {
        launched.push('next')
      })
      // Admitted with 1s of its 10s left: below the launch budget, so no wsl.exe starts.
      await vi.advanceTimersByTimeAsync(10_000 - BRIDGE_CLI_MIN_LAUNCH_BUDGET_MS + 500)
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

  it('lets a queued read outwait its deadline without failing, then gives it the full deadline', async () => {
    const FEDORA = freshDistro()
    vi.useFakeTimers()
    try {
      const holders = Array.from({ length: BRIDGE_CLI_DISTRO_CAP }, () =>
        Promise.withResolvers<void>()
      )
      const held = holders.map((h) =>
        withBridgeCliDistroSlot(FEDORA, { timeoutMs: 60_000 }, () => h.promise)
      )
      const budgets: number[] = []
      const read = withBridgeCliDistroSlot(FEDORA, { timeoutMs: 30_000 }, async (ms) => {
        budgets.push(ms)
        return 'read'
      })
      // A refocus burst: the read stays queued past its own 30s deadline.
      await vi.advanceTimersByTimeAsync(45_000)
      holders[0].resolve()
      await held[0]
      await expect(read).resolves.toBe('read')
      expect(budgets).toEqual([30_000])
      holders[1].resolve()
      await held[1]
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps queued writes first-in, first-out ahead of reads', async () => {
    const FEDORA = freshDistro()
    const holders = Array.from({ length: BRIDGE_CLI_DISTRO_CAP }, () =>
      Promise.withResolvers<void>()
    )
    const held = holders.map((h) =>
      withBridgeCliDistroSlot(FEDORA, { timeoutMs: 60_000 }, () => h.promise)
    )
    const order: string[] = []
    const queue = (id: string, urgent: boolean) =>
      withBridgeCliDistroSlot(FEDORA, { timeoutMs: 60_000, urgent }, async () => {
        order.push(id)
      })
    const calls = [queue('read', false), queue('write-1', true), queue('write-2', true)]
    for (const h of holders) {
      h.resolve()
    }
    await Promise.all([...held, ...calls])
    expect(order).toEqual(['write-1', 'write-2', 'read'])
  })

  it('admits a queued write ahead of queued background reads', async () => {
    const FEDORA = freshDistro()
    const holders = Array.from({ length: BRIDGE_CLI_DISTRO_CAP }, () =>
      Promise.withResolvers<void>()
    )
    const held = holders.map((h) =>
      withBridgeCliDistroSlot(FEDORA, { timeoutMs: 60_000 }, () => h.promise)
    )
    const order: string[] = []
    const read = withBridgeCliDistroSlot(FEDORA, { timeoutMs: 60_000 }, async () => {
      order.push('read')
    })
    const write = withBridgeCliDistroSlot(FEDORA, { timeoutMs: 60_000, urgent: true }, async () => {
      order.push('write')
    })
    for (const h of holders) {
      h.resolve()
    }
    await Promise.all([...held, read, write])
    expect(order).toEqual(['write', 'read'])
  })
})
