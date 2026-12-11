// rg never runs in a WSL distro: a `\\wsl.localhost` root (a project opened through the retired
// bridge) is refused before wsl.exe, a spawn, or a stat of the share that would boot the distro.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const spawned = vi.hoisted(() => vi.fn())
vi.mock('../git/command-runner/host-routing/wsl-aware-spawn', () => ({ wslAwareSpawn: spawned }))
const statted = vi.hoisted(() => vi.fn(async () => true))
vi.mock('../../shared/ripgrep/ripgrep-process-availability', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isRipgrepSpawnCwdUsable: statted
}))

import { spawnBundledRipgrep } from './bundled-ripgrep-spawn'
import { listMarkdownDocuments } from '../ipc/filesystem/search/markdown-documents'
import { WslBridgeOfflineError } from '../wsl/host-lifecycle/wsl-bridge-offline'

const BRIDGE_ROOT = '\\\\wsl.localhost\\Ubuntu\\home\\qa\\proj'
const platform = process.platform

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  vi.clearAllMocks()
})

describe('bundled rg on Windows', () => {
  it('refuses a WSL share cwd as offline instead of routing rg into the distro', () => {
    expect(() =>
      spawnBundledRipgrep(['--files'], { cwd: BRIDGE_ROOT, stdio: ['ignore', 'pipe', 'pipe'] })
    ).toThrow(WslBridgeOfflineError)
    expect(spawned).not.toHaveBeenCalled()
  })

  it('refuses a bridge markdown listing without probing the share for a missing root', async () => {
    await expect(listMarkdownDocuments(BRIDGE_ROOT)).rejects.toBeInstanceOf(WslBridgeOfflineError)
    expect(spawned).not.toHaveBeenCalled()
    expect(statted).not.toHaveBeenCalled()
  })

  it('spawns host rg for a drive root, with no distro or guest command', () => {
    spawnBundledRipgrep(['--files'], { cwd: 'C:\\src\\proj', stdio: ['ignore', 'pipe', 'pipe'] })
    expect(spawned).toHaveBeenCalledWith(expect.any(String), ['--files'], {
      cwd: 'C:\\src\\proj',
      stdio: ['ignore', 'pipe', 'pipe']
    })
  })
})
