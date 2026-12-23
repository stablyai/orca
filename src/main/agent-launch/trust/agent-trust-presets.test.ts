import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import { markAntigravityWorkspaceTrusted } from './agent-trust-presets'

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
      trustedWorkspaces: [realpathSync.native(workspace)],
      otherKey: 1
    })
  })
})
