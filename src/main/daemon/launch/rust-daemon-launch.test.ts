import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// The telemetry client pulls the full main-process telemetry stack; the gates under test only
// need it to be callable.
vi.mock('../../telemetry/rust-native-daemon-telemetry', () => ({
  trackRustNativeDaemonLaunch: vi.fn()
}))

import { resolveRustDaemonBinary, rustDaemonCandidates } from './rust-daemon-launch'
import { requiresMacSignedTerminalHostBundle } from '../executable-host/macos/macos-daemon-bundle'
import { rustSidecarCandidates } from '../../ipc/filesystem/watcher-process/child-lifecycle/parcel-watcher-child-launch'
import {
  resolveDevCheckoutRoot,
  resolveEntryScriptDir
} from '../../worker-threads/worker-thread-entry-path'

describe('native helper binary candidate resolution', () => {
  it('never includes process.cwd() and omits dev native/ paths in packaged builds', () => {
    const packagedLayout = {
      isPackaged: true,
      resourcesPath: '/opt/Orca/resources',
      moduleDir: '/opt/Orca/resources/app.asar/out/main'
    }
    const devLayout = {
      isPackaged: false,
      resourcesPath: undefined,
      moduleDir: '/orca-checkout/out/main'
    }

    for (const getCandidates of [rustDaemonCandidates, rustSidecarCandidates]) {
      const packaged = getCandidates(packagedLayout)
      expect(packaged.some((p) => p.startsWith(resolve(process.cwd(), 'native')))).toBe(false)
      expect(packaged.some((p) => p.includes('/native/'))).toBe(false)

      const dev = getCandidates(devLayout)
      expect(dev.some((p) => p.startsWith(resolve(process.cwd(), 'native')))).toBe(false)
      expect(dev.some((p) => p.startsWith('/orca-checkout/native/'))).toBe(true)
    }
  })

  it('offers a dev checkout root only to an unpackaged <checkout>/out/main bundle', () => {
    const layout = (moduleDir: string, isPackaged = false) => ({
      isPackaged,
      resourcesPath: undefined,
      moduleDir
    })
    expect(resolveDevCheckoutRoot(layout('/orca-checkout/out/main'))).toBe('/orca-checkout')
    expect(resolveDevCheckoutRoot(layout('/orca-checkout/out/main', true))).toBeNull()
    // orcad installs and app-less children of a packaged app report isPackaged: false.
    expect(resolveDevCheckoutRoot(layout('/home/u/.orca/server/1.2.3'))).toBeNull()
    expect(resolveDevCheckoutRoot(layout('/opt/Orca/resources/app.asar/out/main'))).toBeNull()
    expect(
      rustDaemonCandidates(layout('/home/u/.orca/server/1.2.3')).some((p) => p.includes('native'))
    ).toBe(false)
  })

  it('never derives a script dir from an Electron or relative argv[1]', () => {
    expect(resolveEntryScriptDir('/srv/orcad/orcad.js', false)).toBe('/srv/orcad')
    // Packaged Electron passes user arguments (flags, URLs, opened paths) as argv[1].
    expect(resolveEntryScriptDir('/cloned-repo/README.md', true)).toBeNull()
    expect(resolveEntryScriptDir('--flag', false)).toBeNull()
    expect(resolveEntryScriptDir('.', false)).toBeNull()
    expect(resolveEntryScriptDir('/$bunfs/root/orcad', false)).toBeNull()
    expect(resolveEntryScriptDir('', false)).toBeNull()
  })
})

// #54923 follow-up: only packaged macOS Electron needs the signed `Orca Terminal Host.app`
// (TCC attribution); the standalone Bun orcad has no .app bundle and no node-pty fallback,
// so forcing the bundle there would leave remote macOS hosts without any terminal daemon.
describe('requiresMacSignedTerminalHostBundle', () => {
  const base: Parameters<typeof requiresMacSignedTerminalHostBundle>[0] = {
    platform: 'darwin',
    terminalHostBinOverride: undefined,
    bunCompiledExecutable: false,
    packaged: true
  }

  it('requires the signed bundle only for packaged macOS Electron without an override', () => {
    expect(requiresMacSignedTerminalHostBundle(base)).toBe(true)
    expect(requiresMacSignedTerminalHostBundle({ ...base, bunCompiledExecutable: true })).toBe(
      false
    )
    expect(requiresMacSignedTerminalHostBundle({ ...base, packaged: false })).toBe(false)
    expect(requiresMacSignedTerminalHostBundle({ ...base, platform: 'linux' })).toBe(false)
    expect(
      requiresMacSignedTerminalHostBundle({ ...base, terminalHostBinOverride: '/bin/host' })
    ).toBe(false)
  })
})

// Rollout invariant: macOS & Linux default ON (with ORCA_USE_RUST_DAEMON=0 kill switch);
// Windows stays opt-in (ORCA_USE_RUST_DAEMON=1).
describe('resolveRustDaemonBinary rollout gate', () => {
  let tempDir: string
  let binPath: string

  beforeAll(() => {
    tempDir = mkdtempSync(join(os.tmpdir(), 'orca-rust-daemon-gate-'))
    binPath = join(tempDir, process.platform === 'win32' ? 'host.exe' : 'host')
    writeFileSync(binPath, '#!/bin/sh\n')
    chmodSync(binPath, 0o755)
  })

  afterAll(() => {
    rmSync(tempDir, { recursive: true, force: true })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('defaults ON on macOS/Linux and opt-in on Windows', async () => {
    vi.stubEnv('ORCA_TERMINAL_HOST_BIN', binPath)
    vi.stubEnv('ORCA_USE_RUST_DAEMON', undefined)
    await expect(resolveRustDaemonBinary()).resolves.toBe(
      process.platform === 'win32' ? null : binPath
    )
  })

  it('honors ORCA_USE_RUST_DAEMON=0 kill switch and ORCA_USE_RUST_DAEMON=1 opt-in', async () => {
    vi.stubEnv('ORCA_TERMINAL_HOST_BIN', binPath)
    vi.stubEnv('ORCA_USE_RUST_DAEMON', '0')
    await expect(resolveRustDaemonBinary()).resolves.toBeNull()

    vi.stubEnv('ORCA_USE_RUST_DAEMON', '1')
    await expect(resolveRustDaemonBinary()).resolves.toBe(binPath)
  })
})
