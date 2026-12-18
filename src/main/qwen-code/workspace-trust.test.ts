import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse as parseJsonc } from 'jsonc-parser'
import { afterEach, describe, expect, it } from 'vitest'
import { markQwenWorkspaceTrusted } from './workspace-trust'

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

function readSettings(path: string): unknown {
  return parseJsonc(readFileSync(path, 'utf8'))
}

describe('markQwenWorkspaceTrusted', () => {
  it('writes the workspace into QWEN_CONFIG_DIR, then QWEN_CLI_HOME, ahead of QWEN_HOME', () => {
    const home = makeTempDir('orca-qwen-trust-home-')
    const workspace = makeTempDir('orca-qwen-trust-ws-')
    const canonical = realpathSync.native(workspace)
    const qwenHome = join(makeTempDir('orca-qwen-trust-account-'), 'account')
    const configDir = join(makeTempDir('orca-qwen-trust-config-'), 'cfg')
    const cliHome = join(makeTempDir('orca-qwen-trust-cli-'), 'cli')

    markQwenWorkspaceTrusted(
      workspace,
      { QWEN_HOME: qwenHome, QWEN_CONFIG_DIR: configDir, QWEN_CLI_HOME: cliHome },
      home
    )
    expect(readSettings(join(configDir, 'settings.json'))).toEqual({
      permissions: { trustDirectories: [canonical] }
    })

    markQwenWorkspaceTrusted(workspace, { QWEN_HOME: qwenHome, QWEN_CLI_HOME: cliHome }, home)
    expect(readSettings(join(cliHome, '.qwen', 'settings.json'))).toEqual({
      permissions: { trustDirectories: [canonical] }
    })

    expect(existsSync(join(qwenHome, 'settings.json'))).toBe(false)
    expect(existsSync(join(home, '.qwen', 'settings.json'))).toBe(false)
  })

  it('writes the workspace into QWEN_HOME when it is the only override', () => {
    const home = makeTempDir('orca-qwen-trust-home-')
    const workspace = makeTempDir('orca-qwen-trust-ws-')
    const qwenHome = join(makeTempDir('orca-qwen-trust-account-'), 'account')

    markQwenWorkspaceTrusted(workspace, { QWEN_HOME: qwenHome }, home)

    expect(readSettings(join(qwenHome, 'settings.json'))).toEqual({
      permissions: { trustDirectories: [realpathSync.native(workspace)] }
    })
    expect(existsSync(join(home, '.qwen', 'settings.json'))).toBe(false)
  })

  it('falls back to ~/.qwen when QWEN_HOME is relative', () => {
    const home = makeTempDir('orca-qwen-trust-fallback-home-')
    const workspace = makeTempDir('orca-qwen-trust-fallback-ws-')

    markQwenWorkspaceTrusted(workspace, { QWEN_HOME: 'relative-qwen' }, home)

    expect(readSettings(join(home, '.qwen', 'settings.json'))).toEqual({
      permissions: { trustDirectories: [realpathSync.native(workspace)] }
    })
  })

  it('keeps a UTF-8 BOM and minified single-line layout when appending a trusted directory', () => {
    const home = makeTempDir('orca-qwen-trust-bom-home-')
    const workspace = makeTempDir('orca-qwen-trust-bom-ws-')
    const configDir = join(home, '.qwen')
    const settingsPath = join(configDir, 'settings.json')
    mkdirSync(configDir, { recursive: true })
    const bom = String.fromCharCode(0xfeff)
    writeFileSync(settingsPath, `${bom}{"permissions":{"trustDirectories":["/existing"]}}`)

    markQwenWorkspaceTrusted(workspace, {}, home)

    const updated = readFileSync(settingsPath, 'utf8')
    const canonical = realpathSync.native(workspace)
    expect(updated).toBe(
      `${bom}{"permissions":{"trustDirectories":["/existing",${JSON.stringify(canonical)}]}}`
    )
    expect(JSON.parse(updated.slice(1))).toEqual({
      permissions: { trustDirectories: ['/existing', canonical] }
    })
  })
})
