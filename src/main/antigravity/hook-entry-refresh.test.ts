import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Os from 'node:os'
import type * as HookWriter from '../agent-hooks/installation/configuration/hooks-json-write'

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
vi.mock('../agent-hooks/installation/configuration/hooks-json-write', async (original) => {
  const writer = await original<typeof HookWriter>()
  return { ...writer, writeHooksJson: vi.fn(writer.writeHooksJson) }
})

import { AntigravityHookService } from './hook-service'
import { writeHooksJson } from '../agent-hooks/installation/configuration/hooks-json-write'

const configPath = (): string => join(home.dir, '.gemini', 'config', 'hooks.json')
const oldCommand = '/old/.orca/agent-hooks/antigravity-hook.sh'

function seed(raw: string): void {
  mkdirSync(dirname(configPath()), { recursive: true })
  writeFileSync(configPath(), raw)
}

function seedWindowsLaunchers(): void {
  if (process.platform !== 'win32') {
    return
  }
  const dir = join(home.dir, '.orca', 'agent-hooks')
  mkdirSync(dir, { recursive: true })
  for (const name of [
    'antigravity-hook.cmd',
    'antigravity-pre-invocation.cmd',
    'antigravity-post-invocation.cmd',
    'antigravity-stop.cmd',
    'antigravity-pre-tool-use.cmd',
    'antigravity-post-tool-use.cmd'
  ]) {
    writeFileSync(join(dir, name), '@echo off\r\n')
  }
}

beforeEach(() => {
  home.dir = mkdtempSync(join(tmpdir(), 'antigravity-entry-refresh-'))
})

afterEach(() => {
  vi.mocked(fsPromises.readFile).mockRestore()
  vi.mocked(writeHooksJson).mockClear()
  rmSync(home.dir, { recursive: true, force: true })
})

describe('Antigravity startup hook refresh', () => {
  it('refreshes an existing script without writing config that has no Orca commands', async () => {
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

    expect(readFileSync(scriptPath, 'utf8')).not.toBe('obsolete script')
    expect(readFileSync(configPath(), 'utf8')).toBe(
      '{ "orca-status": { "Stop": [{"command":"echo user"}] }, "other": 1 }\n'
    )
    expect(existsSync(`${configPath()}.bak`)).toBe(false)
  })

  it('refreshes stale owned commands in place and keeps user entries byte-for-byte', async () => {
    seedWindowsLaunchers()
    seed(`{ "orca-status": {
  "PreToolUse": [{"command":"echo shadowed user"}],
  "PreToolUse": [{ "matcher" : "*", "hooks": [
    { "type" : "command", "command" : "echo user", "timeout":1e1 },
    {"type":"command","command":${JSON.stringify(oldCommand)},"async":true},
    {"type":"command","args":["ignored"],"command":"/bin/sh","args":["-c",${JSON.stringify(oldCommand)}]}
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
    expect(config['orca-status'].PreToolUse[0].hooks[2]).not.toHaveProperty('args')
    expect(config['orca-status'].PreToolUse[0].hooks[2].command).not.toContain('/old/')
    expect(writeHooksJson).not.toHaveBeenCalled()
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
    seedWindowsLaunchers()
    seed(
      `{"orca-status":{"PreToolUse":[{"hooks":[{"type":"command","command":${JSON.stringify(oldCommand)}}]}]}}`
    )
    const read = vi.mocked(fsPromises.readFile).getMockImplementation()!
    let changed = false
    vi.mocked(fsPromises.readFile).mockImplementation(async (...args) => {
      const snapshot = await read(...args)
      if (args[0] === configPath() && !changed) {
        changed = true
        writeFileSync(configPath(), '{ "user saved": "newer configuration" }\n')
      }
      return snapshot
    })

    await expect(new AntigravityHookService().refreshManagedScripts()).rejects.toThrow(
      'changed while Orca was updating it'
    )

    expect(readFileSync(configPath(), 'utf8')).toBe('{ "user saved": "newer configuration" }\n')
    expect(existsSync(`${configPath()}.bak`)).toBe(false)
  })

  it.each(['core', 'event'])(
    'keeps a guarded Windows entry byte-for-byte when its %s launcher is missing',
    async (missing) => {
      const platform = process.platform
      Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
      try {
        seedWindowsLaunchers()
        rmSync(
          join(
            home.dir,
            '.orca',
            'agent-hooks',
            missing === 'core' ? 'antigravity-hook.cmd' : 'antigravity-pre-tool-use.cmd'
          )
        )
        const guard =
          "if (Test-Path -LiteralPath 'C:/old/.orca/agent-hooks/antigravity-hook.ps1' -PathType Leaf) { & 'C:/old/.orca/agent-hooks/antigravity-hook.ps1'; exit $LASTEXITCODE }; exit 0"
        const command = `powershell -NoProfile -EncodedCommand ${Buffer.from(guard, 'utf16le').toString('base64')}`
        seed(
          `{ "orca-status": { "PreToolUse": [{ "matcher": "*", "hooks": [{"type":"command", "command": ${JSON.stringify(command)}}] }] } }\n`
        )
        const raw = readFileSync(configPath(), 'utf8')
        await new AntigravityHookService().refreshManagedScripts()
        expect(readFileSync(configPath(), 'utf8')).toBe(raw)
        expect(existsSync(`${configPath()}.bak`)).toBe(false)
      } finally {
        Object.defineProperty(process, 'platform', { configurable: true, value: platform })
      }
    }
  )
})
