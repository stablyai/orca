import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { qwenHomeConfigDir, qwenTrustConfigDir } from './qwen-config-dir'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('qwen-config-dir', () => {
  it('reads QWEN_HOME case-insensitively on win32 and exact-case on posix', () => {
    const home = makeTempDir('orca-qwen-dir-home-')
    const custom = join(makeTempDir('orca-qwen-dir-custom-'), 'qwen')

    expect(qwenHomeConfigDir({ qwen_home: custom }, home, 'win32')).toBe(custom)
    expect(qwenHomeConfigDir({ Qwen_Home: custom }, home, 'linux')).toBe(join(home, '.qwen'))
  })

  it('reads QWEN_CONFIG_DIR, QWEN_CLI_HOME, and QWEN_HOME case-insensitively on win32 with precedence', () => {
    const home = makeTempDir('orca-qwen-trust-home-')
    const configDir = join(makeTempDir('orca-qwen-trust-cfg-'), 'cfg')
    const cliHome = join(makeTempDir('orca-qwen-trust-cli-'), 'cli')
    const qwenHome = join(makeTempDir('orca-qwen-trust-account-'), 'account')

    expect(
      qwenTrustConfigDir(
        { qwen_config_dir: configDir, Qwen_Cli_Home: cliHome, qwen_home: qwenHome },
        home,
        'win32'
      )
    ).toBe(configDir)

    expect(qwenTrustConfigDir({ Qwen_Cli_Home: cliHome, qwen_home: qwenHome }, home, 'win32')).toBe(
      join(cliHome, '.qwen')
    )

    expect(qwenTrustConfigDir({ qwen_home: qwenHome }, home, 'win32')).toBe(qwenHome)

    expect(
      qwenTrustConfigDir({ qwen_config_dir: configDir, qwen_cli_home: cliHome }, home, 'linux')
    ).toBe(join(home, '.qwen'))
  })
})
