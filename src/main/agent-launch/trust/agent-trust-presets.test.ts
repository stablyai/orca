import * as fsPromises from 'node:fs/promises'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import { markAntigravityWorkspaceTrusted } from './agent-trust-presets'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual: typeof fsPromises = await importOriginal()
  return { ...actual, readFile: vi.fn(actual.readFile) }
})

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
  vi.unstubAllEnvs()
})

describe('markAntigravityWorkspaceTrusted', () => {
  it('records trust when the settings.json starts with a UTF-8 BOM', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-antigravity-trust-'))
    tempDirs.push(dir)
    const workspace = join(dir, 'workspace')
    const configDir = join(dir, 'home', '.gemini', 'antigravity-cli')
    const configPath = join(configDir, 'settings.json')
    mkdirSync(workspace)
    mkdirSync(configDir, { recursive: true })
    writeFileSync(configPath, `\uFEFF${JSON.stringify({ trustedWorkspaces: [], otherKey: 1 })}`)
    vi.stubEnv('ORCA_USER_DATA_PATH', join(dir, 'user-data'))

    await markAntigravityWorkspaceTrusted(workspace, join(dir, 'home'))

    expect(parseJsonWithoutByteOrderMark(readFileSync(configPath, 'utf-8'))).toEqual({
      trustedWorkspaces: [realpathSync.native(workspace)],
      otherKey: 1
    })
  })

  it('keeps a settings.json save agy made between the read and the write', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-antigravity-trust-'))
    tempDirs.push(dir)
    const workspace = join(dir, 'workspace')
    const configPath = join(dir, 'home', '.gemini', 'antigravity-cli', 'settings.json')
    mkdirSync(workspace)
    mkdirSync(join(dir, 'home', '.gemini', 'antigravity-cli'), { recursive: true })
    writeFileSync(configPath, JSON.stringify({ trustedWorkspaces: [] }))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(dir, 'user-data'))
    // agy saves its model choice right after Orca reads the file.
    vi.mocked(fsPromises.readFile).mockImplementationOnce(async () => {
      const before = readFileSync(configPath, 'utf-8')
      writeFileSync(configPath, JSON.stringify({ trustedWorkspaces: [], model: 'saved-by-agy' }))
      return before
    })

    await markAntigravityWorkspaceTrusted(workspace, join(dir, 'home'))

    expect(JSON.parse(readFileSync(configPath, 'utf-8'))).toEqual({
      trustedWorkspaces: [realpathSync.native(workspace)],
      model: 'saved-by-agy'
    })
  })
})
