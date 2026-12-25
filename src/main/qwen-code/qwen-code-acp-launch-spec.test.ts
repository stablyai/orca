import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { QWEN_CODE_LAUNCH_SPEC } from './qwen-code-acp-launch-spec'

describe('QWEN_CODE_LAUNCH_SPEC account binding', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('pins Qwen Code chats to QWEN_CONFIG_DIR and QWEN_CLI_HOME without QWEN_HOME', async () => {
    vi.stubEnv('QWEN_HOME', undefined)
    vi.stubEnv('QWEN_CONFIG_DIR', undefined)
    vi.stubEnv('QWEN_CLI_HOME', undefined)

    const configDir = join(tmpdir(), 'qwen-config-dir')
    const cliHome = join(tmpdir(), 'qwen-cli-home')
    const stateDirectory = join(tmpdir(), 'orca-state')

    await expect(
      QWEN_CODE_LAUNCH_SPEC.account.resolve({
        launchEnv: { QWEN_CONFIG_DIR: configDir, QWEN_CLI_HOME: cliHome },
        stateDirectory
      })
    ).resolves.toEqual({
      variable: 'QWEN_HOME',
      path: configDir
    })

    await expect(
      QWEN_CODE_LAUNCH_SPEC.account.resolve({
        launchEnv: { QWEN_CLI_HOME: cliHome },
        stateDirectory
      })
    ).resolves.toEqual({
      variable: 'QWEN_HOME',
      path: join(cliHome, '.qwen')
    })

    // Relative overrides fall back to ~/.qwen rather than pinning an unresolved path.
    await expect(
      QWEN_CODE_LAUNCH_SPEC.account.resolve({
        launchEnv: { QWEN_CONFIG_DIR: 'relative/qwen', QWEN_CLI_HOME: 'relative/cli' },
        stateDirectory
      })
    ).resolves.toEqual({
      variable: 'QWEN_HOME',
      path: join(homedir(), '.qwen')
    })
  })
})
