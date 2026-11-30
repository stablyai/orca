import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Os from 'node:os'

const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (original) => {
  const os = await original<typeof Os>()
  return { ...os, homedir: () => home.dir }
})
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof fsPromises>()
  return { ...fs, readFile: vi.fn(fs.readFile) }
})
vi.mock('../agent-hooks/installation/scripts/windows-native-hook-publish', () => ({
  publishBundledWindowsNativeHookExecutable: vi.fn(async () => {})
}))

import { AntigravityHookService } from './hook-service'

const configPath = (): string => join(home.dir, '.gemini', 'config', 'hooks.json')
const oldCommand = '/old/.orca/agent-hooks/antigravity-hook.sh'

function seed(raw: string): void {
  mkdirSync(dirname(configPath()), { recursive: true })
  writeFileSync(configPath(), raw)
}

beforeEach(() => {
  home.dir = mkdtempSync(join(tmpdir(), 'antigravity-entry-refresh-'))
})

afterEach(() => {
  vi.mocked(fsPromises.readFile).mockRestore()
  rmSync(home.dir, { recursive: true, force: true })
})

describe('Antigravity startup hook refresh', () => {
  it('writes nothing when the config has no Orca commands, even with an old script left behind', async () => {
    seed('{ "orca-status": { "Stop": [{"command":"echo user"}] }, "other": 1 }\n')
    const scriptPath = join(
      home.dir,
      '.orca',
      'agent-hooks',
      process.platform === 'win32' ? 'antigravity-hook.cmd' : 'antigravity-hook.sh'
    )
    mkdirSync(dirname(scriptPath), { recursive: true })
    writeFileSync(scriptPath, 'obsolete script')

    await new AntigravityHookService().refreshManagedScripts()

    expect(readFileSync(scriptPath, 'utf8')).toBe('obsolete script')
    expect(readFileSync(configPath(), 'utf8')).toBe(
      '{ "orca-status": { "Stop": [{"command":"echo user"}] }, "other": 1 }\n'
    )
    expect(existsSync(`${configPath()}.bak`)).toBe(false)
  })

  it('refreshes stale owned commands in place and keeps user entries byte-for-byte', async () => {
    seed(`{ "orca-status": {
  "PreToolUse": [{"command":"echo shadowed user"}],
  "PreToolUse": [{ "matcher" : "*", "hooks": [
    { "type" : "command", "command" : "echo user", "timeout":1e1 },
    {"type":"command","command":${JSON.stringify(oldCommand)},"async":true}
  ]}],
  "Stop": [{ "command": "echo untouched", "label": "\\u0041" }]
}, "other-bundle": { "Stop" : [ {"command":"echo other"} ] } }\n`)

    await new AntigravityHookService().refreshManagedScripts()

    const raw = readFileSync(configPath(), 'utf8')
    expect(raw).toContain('{ "type" : "command", "command" : "echo user", "timeout":1e1 }')
    expect(raw).toContain('"PreToolUse": [{"command":"echo shadowed user"}]')
    expect(raw).toContain('"Stop": [{ "command": "echo untouched", "label": "\\u0041" }]')
    expect(raw).toContain('"other-bundle": { "Stop" : [ {"command":"echo other"} ] }')
    const config = JSON.parse(raw)
    expect(Object.keys(config['orca-status'])).toEqual(['PreToolUse', 'Stop'])
    const hook = config['orca-status'].PreToolUse[0].hooks[1]
    expect(hook.async).toBe(true)
    expect(hook.command).not.toContain('/old/')
    if (process.platform !== 'win32') {
      const result = spawnSync('/bin/sh', ['-c', hook.command], {
        input: '{}',
        encoding: 'utf8',
        env: { PATH: process.env.PATH, HOME: home.dir }
      })
      expect(result.status).toBe(0)
      expect(result.stdout).toBe('')
    }
    const refreshed = raw
    await new AntigravityHookService().refreshManagedScripts()
    expect(readFileSync(configPath(), 'utf8')).toBe(refreshed)
  })

  it('rejects a concurrent edit instead of replacing the newer file', async () => {
    seed(
      `{"orca-status":{"PreToolUse":[{"hooks":[{"type":"command","command":${JSON.stringify(oldCommand)}}]}]}}`
    )
    const read = fsPromises.readFile
    vi.mocked(fsPromises.readFile).mockImplementationOnce(async (...args) => {
      const snapshot = await read(...args)
      writeFileSync(configPath(), '{ "user saved": "newer configuration" }\n')
      return snapshot
    })

    await expect(new AntigravityHookService().refreshManagedScripts()).rejects.toThrow(
      'changed while Orca was updating it'
    )

    expect(readFileSync(configPath(), 'utf8')).toBe('{ "user saved": "newer configuration" }\n')
    expect(existsSync(`${configPath()}.bak`)).toBe(false)
  })
})
