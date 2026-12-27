// rg never runs in a WSL distro. A bridge root (a `\\wsl.localhost` folder, or a drive letter
// mapped to one) is refused before wsl.exe, a spawn, or a stat of the share that would
// boot the distro. A distro's drive mount is a Windows folder that host rg reads through its drive.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as FsPromises from 'node:fs/promises'

const spawned = vi.hoisted(() => vi.fn())
vi.mock('../git/command-runner/host-routing/wsl-aware-spawn', () => ({ wslAwareSpawn: spawned }))
const statted = vi.hoisted(() => vi.fn(async () => true))
vi.mock('../../shared/ripgrep/ripgrep-process-availability', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isRipgrepSpawnCwdUsable: statted
}))

import { stat } from 'node:fs/promises'
import { bundledRipgrepHostRoot, spawnBundledRipgrep } from './bundled-ripgrep-spawn'
import { listMarkdownDocuments } from '../filesystem/search/markdown-documents'
import {
  noteWslBridgeOffline,
  resetWslBridgeOfflineForTests,
  setWslBridgeOfflineProjectRoots,
  WslBridgeOfflineError
} from '../wsl/host-lifecycle/wsl-bridge-offline'
import { assertBundledRipgrepRootDistroRunning } from './bundled-ripgrep-wsl-distro-gate'
import { lastKnownWslMappedDrives } from '../wsl/filesystem/wsl-mapped-drive-last-known-read'
import {
  classifySynchronousRipgrepSpawnFailure,
  WslSearchUnavailableError
} from '../../shared/ripgrep/ripgrep-process-availability'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return { ...actual, stat: vi.fn(actual.stat) }
})

const BRIDGE_ROOT = '\\\\wsl.localhost\\Ubuntu\\home\\qa\\proj'
const DRIVE_MOUNT_ROOT = '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\src\\proj'
const MAPPED_ROOT = 'W:\\home\\qa\\proj'
const PIPES = ['ignore', 'pipe', 'pipe'] as const
const platform = process.platform

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  lastKnownWslMappedDrives.clear()
  resetWslBridgeOfflineForTests()
  vi.clearAllMocks()
})

describe('bundled rg on Windows', () => {
  it('refuses a WSL share cwd instead of routing rg into the distro', () => {
    expect(() => spawnBundledRipgrep(['--files'], { cwd: BRIDGE_ROOT, stdio: [...PIPES] })).toThrow(
      WslSearchUnavailableError
    )
    expect(spawned).not.toHaveBeenCalled()
  })

  it('refuses a drive letter last known to map into a distro', () => {
    lastKnownWslMappedDrives.set('W', {
      share: '\\\\wsl.localhost\\Ubuntu\\home',
      at: 1,
      lookup: 'read'
    })
    expect(() => bundledRipgrepHostRoot(MAPPED_ROOT)).toThrow(WslSearchUnavailableError)
  })

  it("reads a distro's drive mount through its Windows drive, not the distro", () => {
    spawnBundledRipgrep(['--files'], { cwd: DRIVE_MOUNT_ROOT, stdio: [...PIPES] })
    expect(spawned).toHaveBeenCalledWith(expect.any(String), ['--files'], {
      cwd: 'C:\\src\\proj',
      stdio: [...PIPES]
    })
  })

  it('keeps an offline drive-mount project refused for Convert, though rg could read its drive', async () => {
    setWslBridgeOfflineProjectRoots(() => [DRIVE_MOUNT_ROOT])
    noteWslBridgeOffline(true)

    await expect(assertBundledRipgrepRootDistroRunning(DRIVE_MOUNT_ROOT)).rejects.toMatchObject({
      distro: 'Ubuntu',
      drive: true
    })
  })

  it('reads an uppercase drive mount through its drive too, not refusing it as offline', () => {
    expect(bundledRipgrepHostRoot('\\\\wsl.localhost\\Ubuntu\\mnt\\C\\src\\proj')).toBe(
      'C:\\src\\proj'
    )
    expect(bundledRipgrepHostRoot('\\\\wsl$\\Ubuntu\\mnt\\D')).toBe('D:\\')
    expect(bundledRipgrepHostRoot('\\\\?\\UNC\\wsl.localhost\\Ubuntu\\mnt\\C\\src')).toBe('C:\\src')
  })

  it('refuses a bridge markdown listing without probing the share for a missing root', async () => {
    await expect(listMarkdownDocuments(BRIDGE_ROOT)).rejects.toBeInstanceOf(
      WslSearchUnavailableError
    )
    expect(spawned).not.toHaveBeenCalled()
    expect(statted).not.toHaveBeenCalled()
  })

  it.each([new WslBridgeOfflineError('Ubuntu'), new WslSearchUnavailableError('Ubuntu')])(
    'keeps a $name typed instead of statting its cwd',
    async (refusal) => {
      await expect(classifySynchronousRipgrepSpawnFailure(refusal, BRIDGE_ROOT)).resolves.toBe(
        refusal
      )
      expect(stat).not.toHaveBeenCalled()
    }
  )

  it('keeps the drive-project mark of an offline worktree, which no move takes', () => {
    setWslBridgeOfflineProjectRoots(() => [{ path: BRIDGE_ROOT, driveProject: true }])
    noteWslBridgeOffline(true)
    expect(() => bundledRipgrepHostRoot(BRIDGE_ROOT)).toThrow('(drive-project-workspace)')
  })

  it('spawns host rg for a drive root, with no distro or guest command', () => {
    spawnBundledRipgrep(['--files'], { cwd: 'C:\\src\\proj', stdio: [...PIPES] })
    expect(spawned).toHaveBeenCalledWith(expect.any(String), ['--files'], {
      cwd: 'C:\\src\\proj',
      stdio: [...PIPES]
    })
  })
})
