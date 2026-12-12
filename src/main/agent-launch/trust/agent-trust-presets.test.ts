import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import { markAntigravityWorkspaceTrusted, markPiWorkspaceTrusted } from './agent-trust-presets'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
  vi.unstubAllEnvs()
})

describe('markAntigravityWorkspaceTrusted', () => {
  it('records trust when the settings.json starts with a UTF-8 BOM', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-antigravity-trust-'))
    tempDirs.push(dir)
    const workspace = join(dir, 'workspace')
    const configDir = join(dir, 'home', '.gemini', 'antigravity-cli')
    const configPath = join(configDir, 'settings.json')
    mkdirSync(workspace)
    mkdirSync(configDir, { recursive: true })
    writeFileSync(configPath, `\uFEFF${JSON.stringify({ trustedWorkspaces: [], otherKey: 1 })}`)
    vi.stubEnv('ORCA_USER_DATA_PATH', join(dir, 'user-data'))

    markAntigravityWorkspaceTrusted(workspace, join(dir, 'home'))

    expect(parseJsonWithoutByteOrderMark(readFileSync(configPath, 'utf-8'))).toEqual({
      trustedWorkspaces: [realpathSync(workspace)],
      otherKey: 1
    })
  })
})

describe('markPiWorkspaceTrusted', () => {
  it('records the canonical worktree without replacing an explicit decline or other decisions', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-pi-trust-'))
    tempDirs.push(dir)
    const workspace = join(dir, 'workspace')
    const declined = join(dir, 'declined')
    const home = join(dir, 'home')
    const trustPath = join(home, '.pi', 'agent', 'trust.json')
    mkdirSync(workspace)
    mkdirSync(declined)
    mkdirSync(join(home, '.pi', 'agent'), { recursive: true })
    writeFileSync(trustPath, JSON.stringify({ [realpathSync(declined)]: false }))

    await markPiWorkspaceTrusted(workspace, home)
    await markPiWorkspaceTrusted(workspace, home)
    expect(parseJsonWithoutByteOrderMark(readFileSync(trustPath, 'utf-8'))).toEqual({
      [realpathSync(declined)]: false,
      [realpathSync(workspace)]: true
    })

    writeFileSync(trustPath, JSON.stringify({ [realpathSync(workspace)]: false }))
    await markPiWorkspaceTrusted(workspace, home)
    expect(parseJsonWithoutByteOrderMark(readFileSync(trustPath, 'utf-8'))).toEqual({
      [realpathSync(workspace)]: false
    })
  })

  it('writes where PI_CODING_AGENT_DIR points the agent', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-pi-trust-env-'))
    tempDirs.push(dir)
    const workspace = join(dir, 'workspace')
    const agentDir = join(dir, 'custom-agent')
    mkdirSync(workspace)

    await markPiWorkspaceTrusted(workspace, join(dir, 'home'), { PI_CODING_AGENT_DIR: agentDir })

    expect(
      parseJsonWithoutByteOrderMark(readFileSync(join(agentDir, 'trust.json'), 'utf-8'))
    ).toEqual({ [realpathSync(workspace)]: true })
  })
})
