import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runProcess } from '@orca/process-host'
import { deferUntilWslDistroRunning } from '../discovery/wsl-background-distro-gate'
import {
  createWslStoppedDistroRecheck,
  WSL_STOPPED_DISTRO_RECHECK_MS
} from './wsl-stopped-distro-recheck'

vi.mock('@orca/process-host', () => ({ runProcess: vi.fn(), runProcessSync: vi.fn() }))
vi.mock('../discovery/wsl-installation', () => ({
  peekWslInstallation: vi.fn(() => 'present'),
  peekWslInstallationAndRefreshIfDue: vi.fn(() => 'present'),
  readWslInstallation: vi.fn(async () => 'present')
}))
vi.mock('../discovery/wsl-discovery-change', () => ({ notifyWslDiscoveryChanged: vi.fn() }))

// Its own distro: in a shared worker the gate's stop notes for another file's distro outlive it.
const DISTRO = 'RecheckDistro'
let running: string[] = []
const spawned: string[][] = []

function listOutput(distros: string[]): Buffer {
  return Buffer.from(distros.map((distro) => `${distro}\r\n`).join(''), 'utf16le')
}

// The registered-list read that resolves an empty running list is cached, not per recheck.
function runningReads(): string[][] {
  return spawned.filter((args) => args.includes('--running'))
}

beforeEach(() => {
  vi.stubGlobal('process', { ...process, platform: 'win32' })
  running = []
  spawned.length = 0
  vi.mocked(runProcess).mockImplementation(async (spec) => {
    const args = [...(spec.args ?? [])]
    spawned.push(args)
    const listed = args.includes('--running') ? running : [DISTRO]
    const bytes = listOutput(listed)
    return { code: 0, signal: null, stdout: '', stdoutBytes: bytes, stderr: '', timedOut: false }
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

it('reads nothing when no stop awaits a start', async () => {
  const recheck = createWslStoppedDistroRecheck()
  expect(await recheck(false)).toBe(false)
  expect(spawned).toEqual([])
})

it('shares one read per window, and callers during it await that read', async () => {
  let clock = 1_000
  const recheck = createWslStoppedDistroRecheck(() => clock)
  expect(await Promise.all([recheck(true), recheck(true), recheck(true)])).toEqual([
    true,
    true,
    true
  ])
  expect(runningReads()).toEqual([['--list', '--running', '--quiet']])
  clock += WSL_STOPPED_DISTRO_RECHECK_MS - 1
  expect(await recheck(true)).toBe(false)
  expect(runningReads()).toHaveLength(1)
  clock += 1
  expect(await recheck(true)).toBe(true)
  expect(runningReads()).toHaveLength(2)
})

it('keeps a stopped distro down and drains its deferral once started elsewhere', async () => {
  let clock = 0
  const recheck = createWslStoppedDistroRecheck(() => clock)
  const verify = vi.fn()
  deferUntilWslDistroRunning(DISTRO, 'wsl-orcad-liveness:recheck', verify)
  await recheck(true)
  expect(verify).not.toHaveBeenCalled()
  running = [DISTRO]
  clock += WSL_STOPPED_DISTRO_RECHECK_MS
  await recheck(true)
  expect(verify).toHaveBeenCalledTimes(1)
  // Only list reads ran: nothing executed in, and so booted, the distro.
  for (const args of spawned) {
    expect(args[0]).toBe('--list')
    expect(args).not.toContain('-d')
  }
})
