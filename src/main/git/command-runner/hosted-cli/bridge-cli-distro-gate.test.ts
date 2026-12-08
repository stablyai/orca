import { afterEach, describe, expect, it, vi } from 'vitest'
import { ghExecFileAsync } from './gh-exec-file'
import { glabExecFileAsync } from './glab-exec-file'
import { BRIDGE_CLI_DISTRO_CAP, withBridgeCliDistroSlot } from './bridge-cli-distro-gate'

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
    for (let i = 0; i < BRIDGE_CLI_DISTRO_CAP; i++) {
      await expect(
        withBridgeCliDistroSlot('Fedora', undefined, () => Promise.reject(new Error('boom')))
      ).rejects.toThrow('boom')
    }
    const run = vi.fn(async () => 'ran')
    await expect(withBridgeCliDistroSlot('Fedora', undefined, run)).resolves.toBe('ran')
    const blocked = Array.from({ length: BRIDGE_CLI_DISTRO_CAP }, () =>
      withBridgeCliDistroSlot('Fedora', undefined, () => Promise.reject(new Error('boom')))
    )
    await Promise.allSettled(blocked)
    await expect(withBridgeCliDistroSlot('Fedora', undefined, run)).resolves.toBe('ran')
  })
})
