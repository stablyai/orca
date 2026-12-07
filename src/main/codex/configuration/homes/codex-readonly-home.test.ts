import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { prepareReadOnlyCodexHome } from './codex-readonly-home'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('prepareReadOnlyCodexHome', () => {
  it('copies auth/config, links sessions, and strips global .rules so allow-rules cannot bypass read-only approvals', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'codex-ro-home-'))
    tempDirs.push(root)
    const sourceHome = path.join(root, 'source-codex')
    const baseDir = path.join(root, 'ro-homes')
    mkdirSync(path.join(sourceHome, 'rules'), { recursive: true })
    mkdirSync(path.join(sourceHome, 'sessions'), { recursive: true })
    writeFileSync(path.join(sourceHome, 'auth.json'), '{"token":"secret"}\n', 'utf8')
    writeFileSync(path.join(sourceHome, 'config.toml'), 'model = "gpt-5.4"\n', 'utf8')
    writeFileSync(
      path.join(sourceHome, 'rules', 'allow-all.rules'),
      'prefix_rule(pattern=["python"], decision="allow")\n',
      'utf8'
    )
    writeFileSync(path.join(sourceHome, 'sessions', 's1.jsonl'), '{}\n', 'utf8')

    const isolated = await prepareReadOnlyCodexHome(sourceHome, 'session-1', baseDir)

    expect(readFileSync(path.join(isolated, 'auth.json'), 'utf8')).toContain('secret')
    expect(readFileSync(path.join(isolated, 'config.toml'), 'utf8')).toContain('gpt-5.4')
    expect(existsSync(path.join(isolated, 'sessions', 's1.jsonl'))).toBe(true)
    expect(readdirSync(path.join(isolated, 'rules'))).toEqual([])

    // Stale .rules dropped into the isolated home are cleared on re-preparation.
    writeFileSync(
      path.join(isolated, 'rules', 'stale.rules'),
      'prefix_rule(pattern=["node"], decision="allow")\n',
      'utf8'
    )
    await prepareReadOnlyCodexHome(sourceHome, 'session-1', baseDir)
    expect(readdirSync(path.join(isolated, 'rules'))).toEqual([])
  })
})
