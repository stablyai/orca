import type * as Os from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof Os>()
  return { ...actual, homedir: () => 'C:\\Users\\example' }
})

import { gajaeCodeUserHome, resolveGajaeCodeHomeForEnv } from './gajae-code-configured-model'
import { GAJAE_CODE_LAUNCH_SPEC } from './gajae-code-acp-launch-spec'

const platform = process.platform
const setPlatform = (value: NodeJS.Platform): void => {
  Object.defineProperty(process, 'platform', { configurable: true, value })
}

afterEach(() => {
  setPlatform(platform)
})

describe('GJC config overrides across platforms', () => {
  it('reads exact-case overrides on POSIX and leaves a differently spelled name alone', () => {
    expect(resolveGajaeCodeHomeForEnv({}, '/Users/dev', 'linux')).toBe('/Users/dev/.gjc/agent')
    expect(
      resolveGajaeCodeHomeForEnv({ GJC_CONFIG_DIR: '.gjc-nightly' }, '/Users/dev', 'linux')
    ).toBe('/Users/dev/.gjc-nightly/agent')
    expect(
      resolveGajaeCodeHomeForEnv(
        { GJC_CODING_AGENT_DIR: '/tmp/gjc home', GJC_CONFIG_DIR: '.gjc-nightly' },
        '/Users/dev',
        'linux'
      )
    ).toBe('/tmp/gjc home')
    expect(
      resolveGajaeCodeHomeForEnv(
        { gjc_config_dir: '.gjc-nightly', gjc_coding_agent_dir: '/tmp/nightly' },
        '/Users/dev',
        'linux'
      )
    ).toBe('/Users/dev/.gjc/agent')
  })

  it('reads a renamed root and an agent override spelled in mixed case on Windows', () => {
    expect(
      resolveGajaeCodeHomeForEnv({ gjc_config_dir: '.gjc-nightly' }, 'C:\\Users\\example', 'win32')
    ).toBe('C:\\Users\\example\\.gjc-nightly\\agent')
    expect(
      resolveGajaeCodeHomeForEnv(
        { gjc_coding_agent_dir: 'C:\\Users\\example\\nightly-home' },
        'C:\\Users\\example',
        'win32'
      )
    ).toBe('C:\\Users\\example\\nightly-home')
    expect(
      resolveGajaeCodeHomeForEnv({ Gjc_Config_Dir: '.gjc-nightly' }, 'C:\\Users\\example', 'win32')
    ).toBe('C:\\Users\\example\\.gjc-nightly\\agent')
  })

  it('keeps GJC_CODING_AGENT_DIR ahead of a renamed root, and falls back to it when relative', () => {
    expect(
      resolveGajaeCodeHomeForEnv(
        { GJC_CODING_AGENT_DIR: 'D:\\gjc-home', GJC_CONFIG_DIR: '.gjc-nightly' },
        'C:\\Users\\example',
        'win32'
      )
    ).toBe('D:\\gjc-home')
    expect(
      resolveGajaeCodeHomeForEnv(
        { gjc_coding_agent_dir: 'D:\\gjc-home', GJC_CONFIG_DIR: '.gjc-nightly' },
        'C:\\Users\\example',
        'win32'
      )
    ).toBe('D:\\gjc-home')
    expect(
      resolveGajaeCodeHomeForEnv(
        { GJC_CODING_AGENT_DIR: '../relative', gjc_config_dir: '.gjc-nightly' },
        'C:\\Users\\example',
        'win32'
      )
    ).toBe('C:\\Users\\example\\.gjc-nightly\\agent')
  })

  it('resolves the broker home from USERPROFILE and a mixed-case renamed root on Windows', () => {
    const env = {
      HOME: '/msys/home/dev',
      USERPROFILE: 'C:\\Users\\example',
      gjc_config_dir: '.gjc-nightly'
    }
    expect(resolveGajaeCodeHomeForEnv(env, gajaeCodeUserHome(env, 'win32'), 'win32')).toBe(
      'C:\\Users\\example\\.gjc-nightly\\agent'
    )
  })

  it('resolves the native executable under Windows LocalAppData instead of an MSYS HOME', () => {
    setPlatform('win32')
    expect(
      GAJAE_CODE_LAUNCH_SPEC.installDirectories({
        homePath: '/msys/home/dev',
        env: { localappdata: 'C:\\Users\\dev\\AppData\\Local' }
      })
    ).toEqual(['C:\\Users\\dev\\AppData\\Local\\gjc'])
    expect(gajaeCodeUserHome({ userprofile: 'C:\\Users\\dev', HOME: '/msys/home/dev' })).toBe(
      'C:\\Users\\dev'
    )
  })

  it('resolves the native GJC launch account from mixed-case Windows overrides', async () => {
    setPlatform('win32')
    const resolve = (launchEnv: NodeJS.ProcessEnv) =>
      GAJAE_CODE_LAUNCH_SPEC.account.resolve({ stateDirectory: 'C:\\state', launchEnv })

    await expect(
      resolve({
        GJC_CODING_AGENT_DIR: undefined,
        USERPROFILE: 'C:\\Users\\example',
        gjc_config_dir: '.gjc-nightly'
      })
    ).resolves.toEqual({
      variable: 'GJC_CODING_AGENT_DIR',
      path: 'C:\\Users\\example\\.gjc-nightly\\agent'
    })
    await expect(
      resolve({
        GJC_CODING_AGENT_DIR: undefined,
        USERPROFILE: 'C:\\Users\\example',
        GJC_CONFIG_DIR: undefined,
        gjc_coding_agent_dir: 'C:\\Users\\example\\nightly-home'
      })
    ).resolves.toEqual({
      variable: 'GJC_CODING_AGENT_DIR',
      path: 'C:\\Users\\example\\nightly-home'
    })
  })

  it('resolves the native GJC launch account from the launch HOME when no account is pinned', async () => {
    setPlatform('linux')
    const resolve = (launchEnv: NodeJS.ProcessEnv) =>
      GAJAE_CODE_LAUNCH_SPEC.account.resolve({ stateDirectory: '/state', launchEnv })
    await expect(resolve({ HOME: '/alt' })).resolves.toEqual({
      variable: 'GJC_CODING_AGENT_DIR',
      path: '/alt/.gjc/agent'
    })
  })
})
