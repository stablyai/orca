import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// The telemetry client pulls the full main-process telemetry stack; the gates under test only
// need it to be callable.
vi.mock('../../telemetry/rust-native-daemon-telemetry', () => ({
  trackRustNativeDaemonLaunch: vi.fn()
}))

import { resolveRustDaemonBinary } from './rust-daemon-launch'

// Rollout invariant (STA-20829, STA-20832): the Rust terminal host must stay opt-in on every
// platform until provider relay capability parity and launchd/AppImage launch parity land.
// Reverting to default-on silently breaks chat restart continuity on macOS/Linux.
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

  it('does not select an available Rust binary unless ORCA_USE_RUST_DAEMON=1', async () => {
    vi.stubEnv('ORCA_TERMINAL_HOST_BIN', binPath)
    vi.stubEnv('ORCA_USE_RUST_DAEMON', undefined)
    await expect(resolveRustDaemonBinary()).resolves.toBeNull()
  })

  it('selects the Rust binary when explicitly opted in', async () => {
    vi.stubEnv('ORCA_TERMINAL_HOST_BIN', binPath)
    vi.stubEnv('ORCA_USE_RUST_DAEMON', '1')
    await expect(resolveRustDaemonBinary()).resolves.toBe(binPath)
  })
})
