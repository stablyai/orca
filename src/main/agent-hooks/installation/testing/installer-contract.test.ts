import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  chmodSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcessSync } from '@orca/process-host'
import { wrapPosixHookCommand } from '../commands/posix-hook-command'
import { wrapWindowsHookCommand } from '../commands/windows-hook-command'
import { writeHooksJson } from '../configuration/hooks-json-write'
import type { HooksConfig } from '../configuration/hook-config-schema'
import '../scripts/hook-post-command'

// Windows file symlinks need elevation, and a junction can only link a directory.
const itFileLinks = it.skipIf(process.platform === 'win32')

let tmpDir: string
let configPath: string

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'orca-installer-utils-test-'))
  configPath = join(tmpDir, 'settings.json')
})

afterEach(() => {
  rmSync(tmpDir, { recursive: true, force: true })
})

describe('writeHooksJson', () => {
  const stopHookConfig = (command: string): HooksConfig => ({
    hooks: { Stop: [{ hooks: [{ type: 'command', command }] }] }
  })

  itFileLinks('updates a symlink target without replacing the hook config link', () => {
    const targetPath = join(tmpDir, 'dotfiles-hooks.json')
    writeFileSync(targetPath, '{"hooks":{}}\n')
    symlinkSync(targetPath, configPath)

    writeHooksJson(configPath, { hooks: { Stop: [] } })

    expect(lstatSync(configPath).isSymbolicLink()).toBe(true)
    expect(JSON.parse(readFileSync(targetPath, 'utf-8'))).toEqual({
      hooks: { Stop: [] }
    })
  })

  it.skipIf(process.platform === 'win32')(
    'keeps an owner-only config owner-only when it rewrites it',
    () => {
      writeFileSync(configPath, '{"hooks":{}}\n')
      chmodSync(configPath, 0o600)

      writeHooksJson(configPath, { hooks: { Stop: [] } })

      expect(statSync(configPath).mode & 0o777).toBe(0o600)
      expect(JSON.parse(readFileSync(configPath, 'utf-8'))).toEqual({ hooks: { Stop: [] } })
    }
  )

  itFileLinks('does not follow an existing .bak symlink', () => {
    const original = '{"hooks":{}}\n'
    const backupTarget = join(tmpDir, 'dotfiles-backup.json')
    writeFileSync(configPath, original, 'utf-8')
    writeFileSync(backupTarget, 'pristine backup target\n', 'utf-8')
    symlinkSync(backupTarget, `${configPath}.bak`)

    expect(() => writeHooksJson(configPath, { hooks: { Stop: [] } })).toThrow(
      'Refusing to overwrite symlinked backup'
    )

    expect(readFileSync(configPath, 'utf-8')).toBe(original)
    expect(lstatSync(`${configPath}.bak`).isSymbolicLink()).toBe(true)
    expect(readFileSync(backupTarget, 'utf-8')).toBe('pristine backup target\n')
  })

  it('rejects a directory .bak without modifying settings.json', () => {
    const original = '{"hooks":{}}\n'
    writeFileSync(configPath, original, 'utf-8')
    mkdirSync(`${configPath}.bak`)

    let caught: unknown
    try {
      writeHooksJson(configPath, { hooks: { Stop: [] } })
    } catch (error) {
      caught = error
    }
    expect(caught).toMatchObject({ code: 'EISDIR' })
    expect(readFileSync(configPath, 'utf-8')).toBe(original)
  })
  it('refuses a stale computedFrom write without overwriting or rotating .bak', () => {
    const original = `${JSON.stringify(stopHookConfig('before'), null, 2)}\n`
    const newer = `${JSON.stringify({ ...stopHookConfig('before'), sentinel_race: 'kept' }, null, 2)}\n`
    writeFileSync(configPath, original)
    writeFileSync(`${configPath}.bak`, '{"bak":true}\n')

    writeFileSync(configPath, newer)
    expect(writeHooksJson(configPath, stopHookConfig('stale'), { computedFrom: original })).toBe(
      false
    )
    expect(readFileSync(configPath, 'utf-8')).toBe(newer)
    expect(readFileSync(`${configPath}.bak`, 'utf-8')).toBe('{"bak":true}\n')
  })

  it('refuses computedFrom null creation if another writer created the file, and leaves no temp file on success', () => {
    const createdPath = join(tmpDir, 'created.json')
    expect(writeHooksJson(createdPath, stopHookConfig('first'), { computedFrom: null })).toBe(true)
    expect(readdirSync(tmpDir)).toEqual(['created.json'])
    expect(JSON.parse(readFileSync(createdPath, 'utf-8'))).toEqual(stopHookConfig('first'))

    const racedContent = '{"sentinel_race":"kept"}\n'
    writeFileSync(createdPath, racedContent)
    expect(writeHooksJson(createdPath, stopHookConfig('late'), { computedFrom: null })).toBe(false)
    expect(readFileSync(createdPath, 'utf-8')).toBe(racedContent)
    expect(readdirSync(tmpDir)).toEqual(['created.json'])
  })

  it('skips .bak when backup is false, enforces defaultMode when preserveMode is false, and refuses computedFrom mismatch even on identical bytes', () => {
    const initial = '{"existing":true}\n'
    writeFileSync(configPath, initial, { mode: 0o644 })

    expect(
      writeHooksJson(
        configPath,
        { existing: true, added: 1 },
        {
          backup: false,
          preserveMode: false,
          defaultMode: 0o600,
          computedFrom: initial
        }
      )
    ).toBe(true)
    expect(readdirSync(tmpDir)).toEqual(['settings.json'])
    if (process.platform !== 'win32') {
      expect(statSync(configPath).mode & 0o777).toBe(0o600)
    }

    const updated = readFileSync(configPath, 'utf-8')
    expect(
      writeHooksJson(
        configPath,
        { existing: true, added: 1 },
        {
          backup: false,
          computedFrom: initial
        }
      )
    ).toBe(false)
    expect(readFileSync(configPath, 'utf-8')).toBe(updated)
  })
})

const paneEnv = { ...process.env, ORCA_PANE_KEY: 'tab-1:leaf-1' }

describe('wrapPosixHookCommand', () => {
  it.skipIf(process.platform === 'win32')(
    'executes a quoted path literally and propagates the script exit code',
    () => {
      const scriptPath = join(tmpDir, "with'quote", 'hook.sh')
      mkdirSync(join(tmpDir, "with'quote"))
      writeFileSync(scriptPath, "#!/bin/sh\nprintf 'quoted-path\n'\nexit 7\n", { mode: 0o755 })
      const result = runProcessSync({
        program: '/bin/sh',
        args: ['-c', wrapPosixHookCommand(scriptPath)],
        env: paneEnv,
        timeoutMs: 5000
      })
      expect(result.code).toBe(7)
      expect(result.stdout).toBe('quoted-path\n')
      expect(result.stderr).toBe('')
    }
  )

  it.skipIf(process.platform === 'win32')(
    'passes a literal environment value only to the guarded script',
    () => {
      const scriptPath = join(tmpDir, 'env-hook.sh')
      const event = "UserPromptSubmit ' $HOME ;"
      writeFileSync(scriptPath, '#!/bin/sh\nprintf "%s" "$ORCA_COPILOT_HOOK_EVENT"\n', {
        mode: 0o755
      })
      const command = wrapPosixHookCommand(scriptPath, { ORCA_COPILOT_HOOK_EVENT: event })
      const result = runProcessSync({
        program: '/bin/sh',
        args: ['-c', `${command}; printf '\n%s' "$ORCA_COPILOT_HOOK_EVENT"`],
        env: { ...paneEnv, ORCA_COPILOT_HOOK_EVENT: 'parent-value' },
        timeoutMs: 5000
      })
      expect(result.code).toBe(0)
      expect(result.stdout).toBe(`${event}\nparent-value`)
      expect(result.stderr).toBe('')
    }
  )

  it.skipIf(process.platform === 'win32')(
    'writes the fallback response and still drains a large stdin payload',
    () => {
      const cmd = wrapPosixHookCommand('/does/not/exist.sh', {}, { fallbackStdout: '{"a":"b"}' })
      const result = runProcessSync({
        program: '/bin/sh',
        args: ['-c', cmd],
        input: 'x'.repeat(1_000_000),
        timeoutMs: 5000
      })
      expect(result.code).toBe(0)
      expect(result.stdout).toBe('{"a":"b"}\n')
    }
  )
})

describe('wrapWindowsHookCommand', () => {
  // Gate events read silence as denial, so answer before a missing-context guard can exit.

  it.skipIf(process.platform !== 'win32')(
    'executes a script path containing a cmd.exe caret literally',
    () => {
      const scriptDir = join(tmpDir, 'home with ^ caret', '.orca', 'agent-hooks')
      mkdirSync(scriptDir, { recursive: true })
      const scriptPath = join(scriptDir, 'codex-hook.cmd')
      writeFileSync(scriptPath, '@echo off\r\nexit /b 7\r\n', 'utf-8')

      const result = runProcessSync({
        program: 'cmd.exe',
        args: ['/d', '/c', wrapWindowsHookCommand(scriptPath)],
        env: { ...process.env, ORCA_WRAP_TEST: 'expanded' },
        timeoutMs: 5000
      })

      expect(result.code).toBe(7)
    }
  )
})
