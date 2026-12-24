import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { QODER_CN_LAUNCH_SPEC } from './qoder-cn-acp-launch-spec'

const originalConfigDir = process.env.QODERCN_CONFIG_DIR
const originalCliHome = process.env.QODERCN_CLI_HOME

function restoreEnv(): void {
  if (originalConfigDir === undefined) {
    delete process.env.QODERCN_CONFIG_DIR
  } else {
    process.env.QODERCN_CONFIG_DIR = originalConfigDir
  }
  if (originalCliHome === undefined) {
    delete process.env.QODERCN_CLI_HOME
  } else {
    process.env.QODERCN_CLI_HOME = originalCliHome
  }
}

describe('QODER_CN_LAUNCH_SPEC.account', () => {
  afterEach(() => {
    restoreEnv()
  })

  it('honors QODERCN_CLI_HOME from launchEnv when QODERCN_CONFIG_DIR is unset', async () => {
    delete process.env.QODERCN_CONFIG_DIR
    delete process.env.QODERCN_CLI_HOME

    const account = QODER_CN_LAUNCH_SPEC.account
    if (!account) {
      throw new Error('expected qoder-cn account binding')
    }

    const cliHome = join(tmpdir(), 'qoder-cn-cli-home')
    const expectedPath = join(cliHome, '.qoder-cn')
    const resolved = await account.resolve({
      launchEnv: { QODERCN_CLI_HOME: cliHome },
      stateDirectory: join(tmpdir(), 'orca-state')
    })

    expect(resolved).toEqual({ variable: 'QODERCN_CONFIG_DIR', path: expectedPath })
    expect(account.environment(resolved, { QODERCN_CLI_HOME: cliHome })).toEqual({
      QODERCN_CLI_HOME: cliHome,
      QODERCN_CONFIG_DIR: expectedPath
    })
  })

  it('inherits QODERCN_CLI_HOME from process.env when launchEnv omits both vars', async () => {
    delete process.env.QODERCN_CONFIG_DIR
    const cliHome = join(tmpdir(), 'qoder-cn-process-home')
    process.env.QODERCN_CLI_HOME = cliHome

    const account = QODER_CN_LAUNCH_SPEC.account
    if (!account) {
      throw new Error('expected qoder-cn account binding')
    }

    const resolved = await account.resolve({
      launchEnv: {},
      stateDirectory: join(tmpdir(), 'orca-state')
    })

    expect(resolved).toEqual({
      variable: 'QODERCN_CONFIG_DIR',
      path: join(cliHome, '.qoder-cn')
    })
  })

  it('prefers QODERCN_CONFIG_DIR and ignores non-absolute QODERCN_CLI_HOME', async () => {
    delete process.env.QODERCN_CONFIG_DIR
    delete process.env.QODERCN_CLI_HOME

    const account = QODER_CN_LAUNCH_SPEC.account
    if (!account) {
      throw new Error('expected qoder-cn account binding')
    }

    const explicitConfigDir = join(tmpdir(), 'qoder-cn-explicit-config')
    const cliHome = join(tmpdir(), 'qoder-cn-ignored-cli-home')
    const stateDirectory = join(tmpdir(), 'orca-state')

    const explicitResolved = await account.resolve({
      launchEnv: {
        QODERCN_CONFIG_DIR: explicitConfigDir,
        QODERCN_CLI_HOME: cliHome
      },
      stateDirectory
    })
    expect(explicitResolved).toEqual({
      variable: 'QODERCN_CONFIG_DIR',
      path: explicitConfigDir
    })

    const fallbackResolved = await account.resolve({
      launchEnv: { QODERCN_CLI_HOME: '~/relative-cli-home' },
      stateDirectory
    })
    expect(fallbackResolved).toEqual({
      variable: 'QODERCN_CONFIG_DIR',
      path: join(homedir(), '.qoder-cn')
    })
  })
})
