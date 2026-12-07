import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { afterEach, describe, expect, it } from 'vitest'
import { prepareReadOnlyCodexHome } from './codex-readonly-home'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('prepareReadOnlyCodexHome', () => {
  it('copies auth/config, links sessions, strips global .rules, and rewrites relative config.toml paths', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'codex-ro-home-'))
    tempDirs.push(root)
    const sourceHome = path.join(root, 'source-codex')
    const baseDir = path.join(root, 'ro-homes')
    mkdirSync(path.join(sourceHome, 'rules'), { recursive: true })
    mkdirSync(path.join(sourceHome, 'sessions'), { recursive: true })
    writeFileSync(path.join(sourceHome, 'auth.json'), '{"token":"secret"}\n', 'utf8')
    writeFileSync(
      path.join(sourceHome, 'config.toml'),
      'model = "gpt-5.4"\nmodel_instructions_file = "prompts/base.md"\nsqlite_home = "./state"\n',
      'utf8'
    )
    if (process.platform !== 'win32') {
      chmodSync(path.join(sourceHome, 'config.toml'), 0o600)
    }
    writeFileSync(
      path.join(sourceHome, 'rules', 'allow-all.rules'),
      'prefix_rule(pattern=["python"], decision="allow")\n',
      'utf8'
    )
    writeFileSync(path.join(sourceHome, 'sessions', 's1.jsonl'), '{}\n', 'utf8')

    const isolated = await prepareReadOnlyCodexHome(sourceHome, 'session-1', baseDir)

    expect(readFileSync(path.join(isolated, 'auth.json'), 'utf8')).toContain('secret')
    const copiedConfig = parseToml(readFileSync(path.join(isolated, 'config.toml'), 'utf8'))
    expect(copiedConfig.model).toBe('gpt-5.4')
    expect(copiedConfig.model_instructions_file).toBe(path.join(sourceHome, 'prompts/base.md'))
    expect(copiedConfig.sqlite_home).toBe(path.join(sourceHome, 'state'))
    if (process.platform !== 'win32') {
      expect(statSync(path.join(isolated, 'config.toml')).mode & 0o777).toBe(0o600)
    }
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

  it('clears stale credentials on account switch, follows symlinked configs, and preserves real fallback sessions dirs', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'codex-ro-switch-'))
    tempDirs.push(root)
    const accountA = path.join(root, 'account-a')
    const accountB = path.join(root, 'account-b')
    const sharedConfigs = path.join(root, 'shared-configs')
    const baseDir = path.join(root, 'ro-homes')
    mkdirSync(path.join(accountA, 'sessions'), { recursive: true })
    mkdirSync(accountB, { recursive: true })
    mkdirSync(sharedConfigs, { recursive: true })
    writeFileSync(path.join(accountA, 'auth.json'), '{"account":"A"}\n', 'utf8')
    writeFileSync(path.join(accountA, 'models_cache.json'), '{"models":["a"]}\n', 'utf8')
    writeFileSync(path.join(sharedConfigs, 'real-config.toml'), 'model = "from-symlink"\n', 'utf8')
    symlinkSync(path.join(sharedConfigs, 'real-config.toml'), path.join(accountB, 'config.toml'))

    // 1. Prepare from Account A, then switch the same session to Account B (which lacks auth.json & models_cache.json).
    const isolated = await prepareReadOnlyCodexHome(accountA, 'session-switch', baseDir)
    expect(existsSync(path.join(isolated, 'auth.json'))).toBe(true)
    expect(existsSync(path.join(isolated, 'models_cache.json'))).toBe(true)
    expect(lstatSync(path.join(isolated, 'sessions')).isSymbolicLink()).toBe(true)

    await prepareReadOnlyCodexHome(accountB, 'session-switch', baseDir)
    expect(existsSync(path.join(isolated, 'auth.json'))).toBe(false)
    expect(existsSync(path.join(isolated, 'models_cache.json'))).toBe(false)
    expect(readFileSync(path.join(isolated, 'config.toml'), 'utf8')).toContain('from-symlink')
    // Stale sessions symlink pointing at Account A is removed when Account B has no sessions dir.
    expect(existsSync(path.join(isolated, 'sessions'))).toBe(false)

    // 2. A real fallback sessions directory in the isolated home is preserved across re-preparation.
    mkdirSync(path.join(isolated, 'sessions'), { recursive: true })
    writeFileSync(path.join(isolated, 'sessions', 'resume-thread.jsonl'), '{"keep":true}\n', 'utf8')
    await prepareReadOnlyCodexHome(accountA, 'session-switch', baseDir)
    expect(lstatSync(path.join(isolated, 'sessions')).isDirectory()).toBe(true)
    expect(readFileSync(path.join(isolated, 'sessions', 'resume-thread.jsonl'), 'utf8')).toContain(
      '"keep":true'
    )
  })
})
