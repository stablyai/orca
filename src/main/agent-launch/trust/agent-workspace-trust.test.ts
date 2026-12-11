import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyAgentWorkspaceTrust } from './agent-workspace-trust'
import { toClaudeTrustKey } from '../../claude/configuration/claude-folder-trust-file'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
  vi.unstubAllEnvs()
})

describe('applyAgentWorkspaceTrust', () => {
  it('does not leak ambient process.env.CLAUDE_CONFIG_DIR when envIsComplete is set', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-claude-trust-env-')))
    tempDirs.push(dir)
    const ambientDir = join(dir, 'ambient')
    const childHome = join(dir, 'child-home')
    const workspace = join(dir, 'workspace')
    mkdirSync(ambientDir)
    mkdirSync(childHome)
    mkdirSync(workspace)
    writeFileSync(join(ambientDir, '.claude.json'), JSON.stringify({ theme: 'ambient' }), {
      mode: 0o600
    })
    vi.stubEnv('CLAUDE_CONFIG_DIR', ambientDir)

    await applyAgentWorkspaceTrust('claude', workspace, {
      env: { HOME: childHome, USERPROFILE: childHome },
      envIsComplete: true,
      claudeAuth: null,
      wslDistro: null,
      connectionId: null
    })

    const key = toClaudeTrustKey(workspace, process.platform === 'win32' ? 'win32' : 'posix')
    expect(JSON.parse(readFileSync(join(childHome, '.claude.json'), 'utf-8'))).toEqual({
      projects: { [key]: { hasTrustDialogAccepted: true } }
    })
    expect(JSON.parse(readFileSync(join(ambientDir, '.claude.json'), 'utf-8'))).toEqual({
      theme: 'ambient'
    })
  })
})
