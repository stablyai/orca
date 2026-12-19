import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { applyAgentWorkspaceTrust } from '../agent-launch/trust/agent-workspace-trust'
import { markQoderWorkspaceTrusted } from './workspace-trust'

const tempDirs: string[] = []

function makeLayout(): { root: string; home: string; workspace: string } {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'orca-qoder-trust-')))
  tempDirs.push(root)
  const home = join(root, 'home')
  const workspace = join(root, 'workspace')
  mkdirSync(home)
  mkdirSync(workspace)
  return { root, home, workspace }
}

function trustedDirectories(configDir: string): unknown {
  return JSON.parse(readFileSync(join(configDir, 'settings.json'), 'utf-8')).permissions
    .trustDirectories
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('markQoderWorkspaceTrusted', () => {
  it('writes under the config root Qoder resolves from its env', () => {
    const { root, home, workspace } = makeLayout()
    const cliHome = join(root, 'cli-home')

    markQoderWorkspaceTrusted(workspace, { QODERCN_CLI_HOME: cliHome }, home, '.qoder-cn')
    // Qoder resolves a relative or `~` value against its cwd, so Orca keeps the default root.
    markQoderWorkspaceTrusted(workspace, { QODER_CONFIG_DIR: '~/alt' }, home, '.qoder')

    expect(trustedDirectories(join(cliHome, '.qoder-cn'))).toEqual([workspace])
    expect(trustedDirectories(join(home, '.qoder'))).toEqual([workspace])
    expect(existsSync(join(home, '.qoder-cn'))).toBe(false)
  })
})

describe('applyAgentWorkspaceTrust for qoder and qoder-cn', () => {
  it('writes each preset under its own CONFIG_DIR from the launch environment', async () => {
    const { root, home, workspace } = makeLayout()
    const env = {
      HOME: home,
      USERPROFILE: home,
      QODER_CONFIG_DIR: join(root, 'qoder'),
      QODERCN_CONFIG_DIR: join(root, 'qoder-cn')
    }
    const options = {
      env,
      envIsComplete: true,
      claudeAuth: null,
      wslDistro: null,
      connectionId: null
    }

    await applyAgentWorkspaceTrust('qoder', workspace, options)
    await applyAgentWorkspaceTrust('qoder-cn', workspace, options)

    expect(trustedDirectories(env.QODER_CONFIG_DIR)).toEqual([workspace])
    expect(trustedDirectories(env.QODERCN_CONFIG_DIR)).toEqual([workspace])
    expect(existsSync(join(home, '.qoder'))).toBe(false)
    expect(existsSync(join(home, '.qoder-cn'))).toBe(false)
  })
})
