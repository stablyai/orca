import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  removeAgentHooksForUninstall,
  runAgentHooksUninstallPreflight
} from '../startup/uninstall/agent-hooks-uninstall-preflight'
import { pathExistsStrict, resolveOrcaInstallIdentity } from './orca-install-identity'
import { removeOrcaOwnedAgentHookDirs } from './orca-uninstall-agent-hook-dirs'

vi.mock('electron', () => ({ app: { exit: vi.fn() } }))

describe('Orca-owned agent-hook dir removal', () => {
  const roots: string[] = []

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true })
    }
  })

  function setup() {
    const root = mkdtempSync(join(tmpdir(), 'orca-agent-hook-dirs-'))
    roots.push(root)
    const homeDir = join(root, 'home')
    const userDataPath = join(root, 'userData')
    const scriptDir = join(homeDir, '.orca', 'agent-hooks')
    const runtimeDir = join(userDataPath, 'agent-hooks')
    mkdirSync(scriptDir, { recursive: true })
    writeFileSync(join(scriptDir, 'codex-hook.cmd'), 'hook')
    mkdirSync(runtimeDir, { recursive: true })
    writeFileSync(join(runtimeDir, 'endpoint.cmd'), 'endpoint')
    return { root, homeDir, userDataPath, scriptDir, runtimeDir }
  }

  it('removes the script and runtime dirs and keeps unrelated user data', async () => {
    const { homeDir, userDataPath, scriptDir, runtimeDir } = setup()
    const keepInOrcaDir = join(homeDir, '.orca', 'keep.txt')
    const keepInUserData = join(userDataPath, 'settings.json')
    writeFileSync(keepInOrcaDir, 'mine')
    writeFileSync(keepInUserData, '{}')

    await removeOrcaOwnedAgentHookDirs({ homeDir, userDataPath })

    expect(existsSync(scriptDir)).toBe(false)
    expect(existsSync(runtimeDir)).toBe(false)
    expect(existsSync(keepInOrcaDir)).toBe(true)
    expect(existsSync(keepInUserData)).toBe(true)
  })

  it('removes ~/.orca itself once the script dir left it empty', async () => {
    const { homeDir, userDataPath, scriptDir } = setup()

    await removeOrcaOwnedAgentHookDirs({ homeDir, userDataPath })

    expect(existsSync(scriptDir)).toBe(false)
    expect(existsSync(join(homeDir, '.orca'))).toBe(false)
  })

  it('is idempotent when the dirs are already gone', async () => {
    const { homeDir, userDataPath, scriptDir, runtimeDir } = setup()

    await removeOrcaOwnedAgentHookDirs({ homeDir, userDataPath })
    await expect(removeOrcaOwnedAgentHookDirs({ homeDir, userDataPath })).resolves.toBeUndefined()

    expect(existsSync(scriptDir)).toBe(false)
    expect(existsSync(runtimeDir)).toBe(false)
  })

  it('refuses to guess a home or userData directory', async () => {
    const { homeDir, scriptDir, runtimeDir } = setup()

    await expect(removeOrcaOwnedAgentHookDirs({ homeDir: ' ' })).rejects.toThrow('home directory')
    await expect(removeOrcaOwnedAgentHookDirs({ homeDir, userDataPath: '' })).rejects.toThrow(
      'userData directory'
    )
    expect(existsSync(scriptDir)).toBe(true)
    expect(existsSync(runtimeDir)).toBe(true)
  })

  it('removes owned dirs only after hook removal succeeds', async () => {
    const { homeDir, userDataPath, scriptDir, runtimeDir } = setup()

    const code = await removeAgentHooksForUninstall(
      async () => [{ agent: 'codex', state: 'not_installed', detail: null, stillPresent: false }],
      () => removeOrcaOwnedAgentHookDirs({ homeDir, userDataPath })
    )

    expect(code).toBe(0)
    expect(existsSync(scriptDir)).toBe(false)
    expect(existsSync(runtimeDir)).toBe(false)
  })

  it('keeps owned dirs when a hook removal reports an error', async () => {
    const { homeDir, userDataPath, scriptDir, runtimeDir } = setup()
    const removeOwnedDirs = vi.fn(() => removeOrcaOwnedAgentHookDirs({ homeDir, userDataPath }))

    const code = await removeAgentHooksForUninstall(
      async () => [{ agent: 'codex', state: 'error', detail: 'boom', stillPresent: true }],
      removeOwnedDirs
    )

    expect(code).toBe(1)
    expect(removeOwnedDirs).not.toHaveBeenCalled()
    expect(existsSync(scriptDir)).toBe(true)
    expect(existsSync(runtimeDir)).toBe(true)
  })

  it('keeps owned dirs when hook removal throws', async () => {
    const { homeDir, userDataPath, scriptDir, runtimeDir } = setup()
    const removeOwnedDirs = vi.fn(() => removeOrcaOwnedAgentHookDirs({ homeDir, userDataPath }))

    const code = await removeAgentHooksForUninstall(async () => {
      throw new Error('config unreadable')
    }, removeOwnedDirs)

    expect(code).toBe(1)
    expect(removeOwnedDirs).not.toHaveBeenCalled()
    expect(existsSync(scriptDir)).toBe(true)
    expect(existsSync(runtimeDir)).toBe(true)
  })

  it('keeps owned dirs when managed hooks are still present after removal', async () => {
    const { homeDir, userDataPath, scriptDir, runtimeDir } = setup()
    const removeOwnedDirs = vi.fn(() => removeOrcaOwnedAgentHookDirs({ homeDir, userDataPath }))

    const code = await removeAgentHooksForUninstall(
      async () => [{ agent: 'codex', state: 'partial', detail: null, stillPresent: true }],
      removeOwnedDirs
    )

    expect(code).toBe(1)
    expect(removeOwnedDirs).not.toHaveBeenCalled()
    expect(existsSync(scriptDir)).toBe(true)
    expect(existsSync(runtimeDir)).toBe(true)
  })

  it('keeps owned dirs when plugin files cannot be proven gone', async () => {
    const { homeDir, userDataPath, scriptDir, runtimeDir } = setup()
    const removeOwnedDirs = vi.fn(() => removeOrcaOwnedAgentHookDirs({ homeDir, userDataPath }))

    const code = await removeAgentHooksForUninstall(
      async () => [{ agent: 'opencode', state: 'not_installed', detail: null, stillPresent: true }],
      removeOwnedDirs
    )

    expect(code).toBe(1)
    expect(removeOwnedDirs).not.toHaveBeenCalled()
    expect(existsSync(scriptDir)).toBe(true)
    expect(existsSync(runtimeDir)).toBe(true)
  })

  it('does not start uninstall cleanup without the NSIS flag', () => {
    expect(runAgentHooksUninstallPreflight([])).toBe(false)
  })

  it('keeps owned dirs when another install remains, even though removals succeeded', async () => {
    const { homeDir, userDataPath, scriptDir, runtimeDir } = setup()
    const removeOwnedDirs = vi.fn(() => removeOrcaOwnedAgentHookDirs({ homeDir, userDataPath }))

    const code = await removeAgentHooksForUninstall(
      async () => [{ agent: 'codex', state: 'not_installed', detail: null, stillPresent: false }],
      removeOwnedDirs,
      async () => 'Orca in C:\\Users\\u\\AppData\\Local\\Programs\\Orca'
    )

    expect(code).toBe(1)
    expect(removeOwnedDirs).not.toHaveBeenCalled()
    expect(existsSync(scriptDir)).toBe(true)
    expect(existsSync(runtimeDir)).toBe(true)
  })

  it('keeps owned dirs when the other-install check fails', async () => {
    const { homeDir, userDataPath, scriptDir, runtimeDir } = setup()
    const removeOwnedDirs = vi.fn(() => removeOrcaOwnedAgentHookDirs({ homeDir, userDataPath }))

    const code = await removeAgentHooksForUninstall(
      async () => [{ agent: 'codex', state: 'not_installed', detail: null, stillPresent: false }],
      removeOwnedDirs,
      async () => {
        throw new Error('identity unreadable')
      }
    )

    expect(code).toBe(1)
    expect(removeOwnedDirs).not.toHaveBeenCalled()
    expect(existsSync(scriptDir)).toBe(true)
    expect(existsSync(runtimeDir)).toBe(true)
  })

  it('keeps owned dirs when this install is still running, even though removals succeeded', async () => {
    const { homeDir, userDataPath, scriptDir, runtimeDir } = setup()
    const removeOwnedDirs = vi.fn(() => removeOrcaOwnedAgentHookDirs({ homeDir, userDataPath }))

    const code = await removeAgentHooksForUninstall(
      async () => [{ agent: 'codex', state: 'not_installed', detail: null, stillPresent: false }],
      removeOwnedDirs,
      async () => null,
      async () => true
    )

    expect(code).toBe(1)
    expect(removeOwnedDirs).not.toHaveBeenCalled()
    expect(existsSync(scriptDir)).toBe(true)
    expect(existsSync(runtimeDir)).toBe(true)
  })

  it('keeps owned dirs when the still-running check fails', async () => {
    const { homeDir, userDataPath, scriptDir, runtimeDir } = setup()
    const removeOwnedDirs = vi.fn(() => removeOrcaOwnedAgentHookDirs({ homeDir, userDataPath }))

    const code = await removeAgentHooksForUninstall(
      async () => [{ agent: 'codex', state: 'not_installed', detail: null, stillPresent: false }],
      removeOwnedDirs,
      async () => null,
      async () => {
        throw new Error('lock unreadable')
      }
    )

    expect(code).toBe(1)
    expect(removeOwnedDirs).not.toHaveBeenCalled()
    expect(existsSync(scriptDir)).toBe(true)
    expect(existsSync(runtimeDir)).toBe(true)
  })

  // The preflight passes pathExistsStrict: only proven absence (ENOENT/ENOTDIR) may read as
  // "no other install"; an inconclusive probe must throw so the gate keeps the owned dirs.
  it('keeps owned dirs when the other-install probe is inconclusive', async () => {
    const { homeDir, userDataPath, scriptDir, runtimeDir } = setup()
    const removeOwnedDirs = vi.fn(() => removeOrcaOwnedAgentHookDirs({ homeDir, userDataPath }))
    const denied = Object.assign(new Error('access denied'), { code: 'EACCES' })
    const findOtherInstall = async () =>
      (
        await resolveOrcaInstallIdentity({
          platform: 'win32',
          isPackaged: true,
          exePath: win32.join('C:\\Users\\u\\AppData\\Local\\Programs\\Orca\\Orca.exe'),
          homeDir,
          env: {
            LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local',
            ProgramFiles: 'C:\\Program Files'
          },
          linuxPackageType: null,
          exists: async () => {
            throw denied
          }
        })
      ).otherOrcaBuildName

    const code = await removeAgentHooksForUninstall(
      async () => [{ agent: 'codex', state: 'not_installed', detail: null, stillPresent: false }],
      removeOwnedDirs,
      findOtherInstall
    )

    expect(code).toBe(1)
    expect(removeOwnedDirs).not.toHaveBeenCalled()
    expect(existsSync(scriptDir)).toBe(true)
    expect(existsSync(runtimeDir)).toBe(true)
  })

  it('strict probe proves absence only on missing-path errors', async () => {
    const { root, scriptDir } = setup()

    await expect(pathExistsStrict(scriptDir)).resolves.toBe(true)
    await expect(pathExistsStrict(join(root, 'missing'))).resolves.toBe(false)
    // ENOTDIR: a path through a regular file is proven absent, not inconclusive.
    await expect(pathExistsStrict(join(scriptDir, 'codex-hook.cmd', 'child'))).resolves.toBe(false)
  })

  it.skipIf(process.platform === 'win32')(
    'strict probe throws on inconclusive FS errors',
    async () => {
      const { root } = setup()
      const loop = join(root, 'loop')
      symlinkSync(loop, loop)

      await expect(pathExistsStrict(loop)).rejects.toThrow()
    }
  )

  it('removes owned dirs when no other install remains', async () => {
    const { homeDir, userDataPath, scriptDir, runtimeDir } = setup()

    const code = await removeAgentHooksForUninstall(
      async () => [{ agent: 'codex', state: 'not_installed', detail: null, stillPresent: false }],
      () => removeOrcaOwnedAgentHookDirs({ homeDir, userDataPath }),
      async () => null,
      async () => false
    )

    expect(code).toBe(0)
    expect(existsSync(scriptDir)).toBe(false)
    expect(existsSync(runtimeDir)).toBe(false)
  })

  it('reports failure when removing the owned dirs fails', async () => {
    const code = await removeAgentHooksForUninstall(
      async () => [{ agent: 'codex', state: 'not_installed', detail: null, stillPresent: false }],
      async () => {
        throw new Error('locked')
      }
    )

    expect(code).toBe(1)
  })

  // Symlinks stand in for Windows junctions/reparse points, which lstat reports the same way.
  describe.skipIf(process.platform === 'win32')('redirected paths', () => {
    function seedRuntimeDir(root: string): string {
      const runtimeDir = join(root, 'userData', 'agent-hooks')
      mkdirSync(runtimeDir, { recursive: true })
      writeFileSync(join(runtimeDir, 'endpoint.cmd'), 'endpoint')
      return runtimeDir
    }

    it('refuses when .orca is a symlink to an outside dir and deletes nothing', async () => {
      const root = mkdtempSync(join(tmpdir(), 'orca-agent-hook-dirs-'))
      roots.push(root)
      const homeDir = join(root, 'home')
      const userDataPath = join(root, 'userData')
      const outsideScriptDir = join(root, 'outside', 'agent-hooks')
      mkdirSync(homeDir, { recursive: true })
      mkdirSync(outsideScriptDir, { recursive: true })
      const sentinel = join(outsideScriptDir, 'sentinel.txt')
      writeFileSync(sentinel, 'not orca')
      symlinkSync(join(root, 'outside'), join(homeDir, '.orca'), 'dir')
      const runtimeDir = seedRuntimeDir(root)

      await expect(removeOrcaOwnedAgentHookDirs({ homeDir, userDataPath })).rejects.toThrow(
        'redirected'
      )

      expect(existsSync(sentinel)).toBe(true)
      expect(existsSync(runtimeDir)).toBe(true)
    })

    it('refuses when the agent-hooks dir itself is a symlink, keeping the target intact', async () => {
      const root = mkdtempSync(join(tmpdir(), 'orca-agent-hook-dirs-'))
      roots.push(root)
      const homeDir = join(root, 'home')
      const userDataPath = join(root, 'userData')
      const outsideScriptDir = join(root, 'outside-agent-hooks')
      mkdirSync(join(homeDir, '.orca'), { recursive: true })
      mkdirSync(outsideScriptDir, { recursive: true })
      const sentinel = join(outsideScriptDir, 'sentinel.txt')
      writeFileSync(sentinel, 'not orca')
      const scriptLink = join(homeDir, '.orca', 'agent-hooks')
      symlinkSync(outsideScriptDir, scriptLink, 'dir')
      const runtimeDir = seedRuntimeDir(root)

      await expect(removeOrcaOwnedAgentHookDirs({ homeDir, userDataPath })).rejects.toThrow(
        'redirected'
      )

      expect(existsSync(sentinel)).toBe(true)
      expect(lstatSync(scriptLink).isSymbolicLink()).toBe(true)
      expect(existsSync(runtimeDir)).toBe(true)
    })

    it('refuses when userData itself is a symlink to an outside profile', async () => {
      const root = mkdtempSync(join(tmpdir(), 'orca-agent-hook-dirs-'))
      roots.push(root)
      const homeDir = join(root, 'home')
      const userDataPath = join(root, 'userData')
      const scriptDir = join(homeDir, '.orca', 'agent-hooks')
      mkdirSync(scriptDir, { recursive: true })
      writeFileSync(join(scriptDir, 'codex-hook.cmd'), 'hook')
      const outsideProfile = join(root, 'outside-profile')
      const outsideRuntimeDir = join(outsideProfile, 'agent-hooks')
      mkdirSync(outsideRuntimeDir, { recursive: true })
      const sentinel = join(outsideRuntimeDir, 'sentinel.txt')
      writeFileSync(sentinel, 'not orca')
      symlinkSync(outsideProfile, userDataPath, 'dir')

      await expect(removeOrcaOwnedAgentHookDirs({ homeDir, userDataPath })).rejects.toThrow(
        'redirected'
      )

      expect(existsSync(sentinel)).toBe(true)
      expect(existsSync(join(scriptDir, 'codex-hook.cmd'))).toBe(true)
    })

    it('refuses when an entry inside agent-hooks is a symlink', async () => {
      const { root, homeDir, userDataPath, scriptDir, runtimeDir } = setup()
      const outside = join(root, 'outside.txt')
      writeFileSync(outside, 'not orca')
      symlinkSync(outside, join(scriptDir, 'evil-link'))

      await expect(removeOrcaOwnedAgentHookDirs({ homeDir, userDataPath })).rejects.toThrow(
        'redirected'
      )

      expect(existsSync(outside)).toBe(true)
      expect(existsSync(join(scriptDir, 'codex-hook.cmd'))).toBe(true)
      expect(existsSync(runtimeDir)).toBe(true)
    })
  })
})
