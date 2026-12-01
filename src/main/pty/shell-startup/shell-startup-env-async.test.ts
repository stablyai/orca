import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { readFileSpy } = vi.hoisted(() => ({ readFileSpy: vi.fn() }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    readFile: (...args: Parameters<typeof actual.readFile>) => {
      readFileSpy(...args)
      return actual.readFile(...args)
    }
  }
})

import {
  __resetShellStartupEnvCache,
  _shellStartupEnvInternals,
  readSessionShellStartupEnvVar
} from './shell-startup-env'
import { warmSessionShellStartupEnvVarsAsync } from './shell-startup-env-async'

let homeDir: string | null = null

afterEach(() => {
  __resetShellStartupEnvCache()
  readFileSpy.mockClear()
  if (homeDir) {
    rmSync(homeDir, { recursive: true, force: true })
    homeDir = null
  }
})

describe('warmSessionShellStartupEnvVarsAsync', () => {
  it('deduplicates concurrent cold warms into one file-read pass and populates sync cache', async () => {
    if (process.platform === 'win32') {
      return
    }
    homeDir = mkdtempSync(join(tmpdir(), 'orca-shell-startup-async-'))
    writeFileSync(
      join(homeDir, '.zshenv'),
      'export PI_CODING_AGENT_DIR="$HOME/.pi-custom"\nexport XDG_CONFIG_HOME="$HOME/.cfg"\n',
      'utf8'
    )
    const parseSpy = vi.spyOn(_shellStartupEnvInternals, 'parseAssignedValue')
    const env = { HOME: homeDir, SHELL: '/bin/zsh' }
    const vars = ['PI_CODING_AGENT_DIR', 'OPENCODE_CONFIG_DIR', 'XDG_CONFIG_HOME']

    await Promise.all(
      Array.from({ length: 100 }, () => warmSessionShellStartupEnvVarsAsync(vars, env))
    )

    // One pass across .zshenv, .zprofile, .zshrc, .zlogin = 4 reads total across all 100 concurrent warms.
    expect(readFileSpy).toHaveBeenCalledTimes(4)
    // 1 ZDOTDIR check + 3 requested vars on the 1 present startup file = 4 parse calls, constant in caller count.
    expect(parseSpy).toHaveBeenCalledTimes(4)
    parseSpy.mockRestore()
    expect(readSessionShellStartupEnvVar('PI_CODING_AGENT_DIR', env)).toBe(`${homeDir}/.pi-custom`)
    expect(readSessionShellStartupEnvVar('XDG_CONFIG_HOME', env)).toBe(`${homeDir}/.cfg`)
    expect(readSessionShellStartupEnvVar('OPENCODE_CONFIG_DIR', env)).toBeUndefined()
  })
})
