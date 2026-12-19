import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeAgentHooksForUninstall } from '../startup/uninstall/agent-hooks-uninstall-preflight'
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
      async () => [{ agent: 'codex', state: 'not_installed', detail: null }],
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
      async () => [{ agent: 'codex', state: 'error', detail: 'boom' }],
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

  it('reports failure when removing the owned dirs fails', async () => {
    const code = await removeAgentHooksForUninstall(
      async () => [{ agent: 'codex', state: 'not_installed', detail: null }],
      async () => {
        throw new Error('locked')
      }
    )

    expect(code).toBe(1)
  })
})
