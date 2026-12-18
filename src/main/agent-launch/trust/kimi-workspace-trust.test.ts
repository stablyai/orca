import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { applyAgentWorkspaceTrust } from './agent-workspace-trust'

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

describe('Kimi workspace pre-trust (KIMI_CODE_HOME)', () => {
  it('writes trust under a trimmed absolute KIMI_CODE_HOME override', async () => {
    const dir = makeTempDir('orca-kimi-trust-abs-')
    const home = join(dir, 'home')
    const workspace = join(dir, 'workspace')
    const kimiHome = join(dir, 'custom-kimi')
    mkdirSync(home)
    mkdirSync(workspace)

    await applyAgentWorkspaceTrust('kimi', workspace, {
      env: { HOME: home, USERPROFILE: home, KIMI_CODE_HOME: `  ${kimiHome}  ` },
      envIsComplete: true,
      claudeAuth: null,
      wslDistro: null,
      connectionId: null
    })

    const trustDir = join(kimiHome, 'workspace-trust')
    expect(existsSync(trustDir)).toBe(true)
    expect(readdirSync(trustDir).some((name) => name.startsWith('wd_'))).toBe(true)
    expect(existsSync(join(home, '.kimi-code', 'workspace-trust'))).toBe(false)
  })

  it('falls back to <agentHome>/.kimi-code when KIMI_CODE_HOME is blank or relative', async () => {
    for (const badOverride of ['   ', 'relative-kimi-home']) {
      const dir = makeTempDir('orca-kimi-trust-fallback-')
      const home = join(dir, 'home')
      const workspace = join(dir, 'workspace')
      mkdirSync(home)
      mkdirSync(workspace)

      await applyAgentWorkspaceTrust('kimi', workspace, {
        env: { HOME: home, USERPROFILE: home, KIMI_CODE_HOME: badOverride },
        envIsComplete: true,
        claudeAuth: null,
        wslDistro: null,
        connectionId: null
      })

      const defaultTrustDir = join(home, '.kimi-code', 'workspace-trust')
      expect(existsSync(defaultTrustDir)).toBe(true)
      expect(readdirSync(defaultTrustDir).some((name) => name.startsWith('wd_'))).toBe(true)
    }
  })
})
