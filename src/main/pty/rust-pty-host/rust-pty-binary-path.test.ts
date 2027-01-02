import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  inspectAppImageGenerationLeases,
  leaseAppImageGenerationForCurrentProcess,
  type AppImageLeaseProcessReader
} from '../../cli/appimage/appimage-generation-lease'
import { resolveRustPtyHostBinaryCandidates } from './rust-pty-binary-path'
import { copyRustPtyHostOffMount } from './rust-pty-host-off-mount'

let base: string
let cacheRoot: string
let generationRoot: string
let mountResources: string

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'orca-appimage-host-'))
  cacheRoot = join(base, 'cache')
  generationRoot = join(cacheRoot, 'a'.repeat(24), 'b'.repeat(24))
  mountResources = join(base, '.mount_orca-Test01', 'resources')
  writeExecutable(join(mountResources, 'bin/orca-terminal-host'))
  vi.stubEnv('ORCA_APPIMAGE_GENERATION_ROOT', generationRoot)
  vi.stubEnv('ORCA_APPIMAGE_APP_VERSION', '1.4.316')
  vi.stubEnv('ORCA_TERMINAL_HOST_BIN', '')
  vi.stubEnv('ORCA_USE_RUST_PTY_HOST', '1')
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(base, { recursive: true, force: true })
})

function writeExecutable(path: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, '#!/bin/sh\n', { mode: 0o755 })
}

function publishGeneration(version: string): string {
  const host = join(generationRoot, 'resources/bin/orca-terminal-host')
  const stamp = join(generationRoot, 'resources/app.asar.unpacked/out/package.json')
  writeExecutable(host)
  mkdirSync(dirname(stamp), { recursive: true })
  writeFileSync(stamp, JSON.stringify({ version }))
  return host
}

const layout = () => ({
  isPackaged: true,
  resourcesPath: mountResources,
  moduleDir: join(mountResources, 'app.asar/out/main')
})
const candidates = () => resolveRustPtyHostBinaryCandidates(layout())

// The mount scan reads POSIX paths; AppImages exist only on Linux.
it.skipIf(process.platform === 'win32')(
  'starts the host only from a matching extracted copy, never from the AppImage mount',
  async () => {
    expect(await candidates()).toEqual([])

    publishGeneration('1.4.315')
    expect(await candidates()).toEqual([])

    const host = publishGeneration('1.4.316')
    expect(await candidates()).toEqual([host])
  }
)

it.skipIf(process.platform === 'win32')(
  'without an extracted copy, gives a host file that outlives the AppImage mount',
  async () => {
    const runtimeDir = join(base, 'daemon')

    const host = await copyRustPtyHostOffMount(runtimeDir, layout())
    rmSync(join(base, '.mount_orca-Test01'), { recursive: true })

    expect(host?.startsWith(join(runtimeDir, 'terminal-host-'))).toBe(true)
    expect(readFileSync(host!, 'utf8')).toBe('#!/bin/sh\n')
    expect(statSync(host!).mode & 0o777).toBe(0o700)
  }
)

it.skipIf(process.platform === 'win32')(
  'leases the bound copy so pruning keeps it for a daemon outside it',
  async () => {
    const reader: AppImageLeaseProcessReader = {
      readStartTicks: () => ({ status: 'present', startTicks: '42' }),
      readBootId: async () => 'boot-1'
    }

    // This pid is not the test's own, so the lease is not removed at exit; the temp folder is.
    await leaseAppImageGenerationForCurrentProcess({ pid: 4242, reader })

    expect(await inspectAppImageGenerationLeases(cacheRoot, generationRoot, reader)).toEqual({
      status: 'live'
    })
  }
)
