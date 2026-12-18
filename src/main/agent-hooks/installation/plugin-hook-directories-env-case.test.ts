import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolvePluginHookDirectories } from './plugin-hook-directories'

describe('resolvePluginHookDirectories Windows case-insensitive env lookups', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-plugin-hook-env-case-'))
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await rm(root, { recursive: true, force: true })
  })

  it('honors case-varied launchSettings and env overrides on win32 only', async () => {
    const homeDir = join(root, 'home')
    const customXdg = join(root, 'xdg-config')
    const customPi = join(root, 'custom-pi')
    const envPi = join(root, 'env-pi')
    const customPrime = join(root, 'custom-prime')
    const envPrime = join(root, 'env-prime')

    const launchSettings = {
      agentDefaultEnv: {
        opencode: { xdg_config_home: customXdg },
        pi: { pi_coding_agent_dir: customPi },
        omp: { Pi_Config_Dir: '.custom-omp' },
        'prime-agent': { Prime_Agent_Coding_Agent_Dir: customPrime }
      }
    }
    const env = {
      pi_coding_agent_dir: envPi,
      pi_config_dir: '.env-omp',
      prime_agent_coding_agent_dir: envPrime
    }

    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const winResult = await resolvePluginHookDirectories(homeDir, env, { launchSettings })

    expect(winResult.openCodeConfigDirs).toContain(join(customXdg, 'opencode'))
    expect(winResult.piAgentDirs.find((entry) => entry.agent === 'pi')?.extensionDirs).toEqual(
      expect.arrayContaining([join(customPi, 'extensions'), join(envPi, 'extensions')])
    )
    expect(winResult.piAgentDirs.find((entry) => entry.agent === 'omp')?.extensionDirs).toEqual(
      expect.arrayContaining([
        join(homeDir, '.custom-omp', 'agent', 'extensions'),
        join(homeDir, '.env-omp', 'agent', 'extensions')
      ])
    )
    expect(
      winResult.piAgentDirs.find((entry) => entry.agent === 'prime-agent')?.extensionDirs
    ).toEqual(
      expect.arrayContaining([join(customPrime, 'extensions'), join(envPrime, 'extensions')])
    )

    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    const linuxResult = await resolvePluginHookDirectories(homeDir, env, { launchSettings })

    expect(linuxResult.openCodeConfigDirs).not.toContain(join(customXdg, 'opencode'))
    expect(linuxResult.piAgentDirs.find((entry) => entry.agent === 'pi')?.extensionDirs).toEqual([
      join(homeDir, '.pi', 'agent', 'extensions')
    ])
    expect(linuxResult.piAgentDirs.find((entry) => entry.agent === 'omp')?.extensionDirs).toEqual([
      join(homeDir, '.omp', 'agent', 'extensions')
    ])
    expect(
      linuxResult.piAgentDirs.find((entry) => entry.agent === 'prime-agent')?.extensionDirs
    ).toEqual([join(homeDir, '.prime', 'agent', 'extensions')])
  })
})
