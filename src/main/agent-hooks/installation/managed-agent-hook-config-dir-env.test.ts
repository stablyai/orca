import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Os from 'node:os'

const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (original) => {
  const os = await original<typeof Os>()
  return { ...os, homedir: () => home.dir, default: { ...os, homedir: () => home.dir } }
})

import {
  MANAGED_AGENT_HOOK_INSTALLERS,
  MANAGED_AGENT_HOOK_REMOVERS,
  MANAGED_AGENT_HOOK_STATUS_READERS
} from './managed-agent-hook-registry'

type Agent = 'codebuddy' | 'openclaude'

function entry<T extends readonly [string, unknown]>(entries: readonly T[], agent: Agent): T[1] {
  const found = entries.find(([name]) => name === agent)
  if (!found) {
    throw new Error(`${agent} is not registered`)
  }
  return found[1]
}

const hasOrcaHooks = (settingsPath: string): boolean =>
  existsSync(settingsPath) && readFileSync(settingsPath, 'utf8').includes(`-hook`)

beforeEach(() => {
  home.dir = mkdtempSync(join(tmpdir(), 'hook-config-dir-env-'))
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(home.dir, { recursive: true, force: true })
})

describe.skipIf(process.platform === 'win32').each([
  ['codebuddy', 'CODEBUDDY_CONFIG_DIR', '.codebuddy'],
  ['openclaude', 'OPENCLAUDE_CONFIG_DIR', '.openclaude']
] as const)('managed %s hooks', (agent, envName, defaultDirName) => {
  it(`install, status and remove follow ${envName}`, async () => {
    const custom = join(home.dir, 'custom')
    vi.stubEnv(envName, custom)
    const settingsPath = join(custom, 'settings.json')

    expect(await entry(MANAGED_AGENT_HOOK_INSTALLERS, agent)()).toMatchObject({
      state: 'installed',
      configPath: settingsPath
    })
    expect(hasOrcaHooks(settingsPath)).toBe(true)
    expect(existsSync(join(home.dir, defaultDirName))).toBe(false)
    expect(await entry(MANAGED_AGENT_HOOK_STATUS_READERS, agent)()).toMatchObject({
      state: 'installed',
      configPath: settingsPath
    })

    expect(await entry(MANAGED_AGENT_HOOK_REMOVERS, agent)()).toMatchObject({
      state: 'not_installed',
      configPath: settingsPath
    })
    expect(hasOrcaHooks(settingsPath)).toBe(false)
  })

  it.each([['unset'], ['empty']])(
    `installs into ~/${defaultDirName} when ${envName} is %s`,
    async (kind) => {
      vi.stubEnv(envName, kind === 'empty' ? '  ' : undefined)
      const settingsPath = join(home.dir, defaultDirName, 'settings.json')

      expect(await entry(MANAGED_AGENT_HOOK_INSTALLERS, agent)()).toMatchObject({
        state: 'installed',
        configPath: settingsPath
      })
      expect(hasOrcaHooks(settingsPath)).toBe(true)
    }
  )
})
