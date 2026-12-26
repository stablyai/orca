import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Os from 'node:os'
import type * as HooksJsonWrite from '../../agent-hooks/installation/configuration/hooks-json-write'

const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (original) => {
  const os = await original<typeof Os>()
  return { ...os, homedir: () => home.dir }
})
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof fsPromises>()
  return { ...fs, readFile: vi.fn(fs.readFile) }
})
vi.mock('../../agent-hooks/installation/scripts/windows-native-hook-publish', () => ({
  publishBundledWindowsNativeHookExecutable: vi.fn(async () => {})
}))
vi.mock('../../agent-hooks/installation/configuration/hooks-json-write', async (original) => {
  const mod = await original<typeof HooksJsonWrite>()
  return { ...mod, writeHooksJson: vi.fn(mod.writeHooksJson) }
})

import { writeHooksJson } from '../../agent-hooks/installation/configuration/hooks-json-write'
import { wrapWindowsHookCommand } from '../../agent-hooks/installation/commands/windows-hook-command'
import { localDiskSftp } from '../../agent-hooks/installation/remote/local-disk-sftp.test-fixture'
import { AntigravityHookService } from './hook-service'
import { getAntigravityTuiStateScript } from './tui-state-script'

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

    expect(writeHooksJson).not.toHaveBeenCalled()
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

  it('preserves a concurrent user edit during remote install and returns a race error without clobbering', async () => {
    const remoteHome = join(home.dir, 'remote-home')
    const remoteConfigPath = join(remoteHome, '.gemini', 'config', 'hooks.json')
    const remoteTempPrefix = `${remoteHome.replace(/\\/g, '/')}/.gemini/config/.`
    const remoteConfigPosix = remoteConfigPath.replace(/\\/g, '/')
    const service = new AntigravityHookService()

    // Concurrent creation when remote hooks.json starts absent must not overwrite the creator.
    let injectedCreate = false
    const createRacingSftp = localDiskSftp({
      onBeforePublish: (_src, dst) => {
        if (!injectedCreate && dst.replace(/\\/g, '/') === remoteConfigPosix) {
          injectedCreate = true
          mkdirSync(dirname(remoteConfigPath), { recursive: true })
          writeFileSync(
            remoteConfigPath,
            JSON.stringify({ 'user-created': { Stop: [{ command: 'echo created' }] } }, null, 2)
          )
        }
      }
    })
    expect((await service.installRemote(createRacingSftp, remoteHome)).state).toBe('installed')
    expect(injectedCreate).toBe(true)
    expect(JSON.parse(readFileSync(remoteConfigPath, 'utf8'))['user-created']).toEqual({
      Stop: [{ command: 'echo created' }]
    })

    // A mid-transfer write failure on a fresh remote target must not leave a truncated hooks.json.
    const quotaHome = join(home.dir, 'remote-quota-home')
    const quotaConfigPath = join(quotaHome, '.gemini', 'config', 'hooks.json')
    const quotaPrefix = `${quotaHome.replace(/\\/g, '/')}/.gemini/config/.`
    const quotaSftp = localDiskSftp({
      failWriteForPath: (path) =>
        path.replace(/\\/g, '/').startsWith(quotaPrefix)
          ? Object.assign(new Error('quota exceeded'), { code: 4 })
          : null
    })
    expect((await service.installRemote(quotaSftp, quotaHome)).state).toBe('error')
    expect(existsSync(quotaConfigPath)).toBe(false)

    // When a remote SFTP server omits hardlink@openssh.com, ssh2 throws without `.code`; fall back to rename.
    const noHardlinkHome = join(home.dir, 'remote-no-hardlink')
    const noHardlinkSftp = localDiskSftp({
      failHardlinkError: new Error('Server does not support this extended request')
    })
    expect((await service.installRemote(noHardlinkSftp, noHardlinkHome)).state).toBe('installed')
    expect(existsSync(join(noHardlinkHome, '.gemini', 'config', 'hooks.json'))).toBe(true)

    // Make the existing remote config need a write so writeTextFileRemoteAtomic stages a temp file.
    const stale = JSON.parse(readFileSync(remoteConfigPath, 'utf8'))
    stale['orca-status'].PreInvocation[0].command = oldCommand
    writeFileSync(remoteConfigPath, `${JSON.stringify(stale, null, 2)}\n`)

    let injected = false
    const concurrentSftp = localDiskSftp({
      onBeforeWrite: (path) => {
        if (!injected && path.replace(/\\/g, '/').startsWith(remoteTempPrefix)) {
          injected = true
          const userEdit = JSON.parse(readFileSync(remoteConfigPath, 'utf8'))
          userEdit['user-task'] = { Stop: [{ type: 'command', command: 'echo remote-user' }] }
          userEdit['orca-status'].Stop[0].timeout = 90
          writeFileSync(remoteConfigPath, `${JSON.stringify(userEdit, null, 2)}\n`)
        }
      }
    })
    const installed = await service.installRemote(concurrentSftp, remoteHome)
    expect(injected).toBe(true)
    expect(installed.state).toBe('installed')
    const merged = JSON.parse(readFileSync(remoteConfigPath, 'utf8'))
    expect(merged['user-task']).toEqual({
      Stop: [{ type: 'command', command: 'echo remote-user' }]
    })
    expect(merged['orca-status'].Stop[0].timeout).toBe(90)

    const staleForRace = JSON.parse(readFileSync(remoteConfigPath, 'utf8'))
    staleForRace['orca-status'].PreInvocation[0].command = oldCommand
    writeFileSync(remoteConfigPath, `${JSON.stringify(staleForRace, null, 2)}\n`)

    let counter = 0
    const racingSftp = localDiskSftp({
      onBeforeWrite: (path) => {
        if (path.replace(/\\/g, '/').startsWith(remoteTempPrefix)) {
          counter += 1
          writeFileSync(
            remoteConfigPath,
            JSON.stringify({ 'user-task': { Stop: [{ command: `echo race-${counter}` }] } })
          )
        }
      }
    })
    const conflict = await service.installRemote(racingSftp, remoteHome)
    expect(counter).toBe(3)
    expect(conflict).toMatchObject({ state: 'error' })
    expect(JSON.parse(readFileSync(remoteConfigPath, 'utf8'))).toEqual({
      'user-task': { Stop: [{ command: `echo race-${counter}` }] }
    })
  })

  it('repairs orphaned args-split PowerShell and cmd.exe Windows entries when scripts are missing, while leaving guarded, foreign, and custom-arg entries untouched', async () => {
    const platform = process.platform
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    try {
      const service = new AntigravityHookService()
      const legacyReadToEnd = wrapWindowsHookCommand(
        'C:\\Users\\Jane Doe\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd'
      )
      const [psExe, ...psArgs] = legacyReadToEnd.split(' ')
      const safeGuardScript =
        "if (Test-Path -LiteralPath 'C:/Users/Jane Doe/.orca/agent-hooks/antigravity-pre-tool-use.cmd' -PathType Leaf) { & 'C:/Users/Jane Doe/.orca/agent-hooks/antigravity-pre-tool-use.cmd'; exit $LASTEXITCODE }; exit 0"
      const safePsArgs = [
        '-NoProfile',
        '-EncodedCommand',
        Buffer.from(safeGuardScript, 'utf16le').toString('base64')
      ]
      const customPsArgs = [...psArgs, '--custom']
      const orphanedCmdArgs = ['/c', 'C:\\Users\\alice\\.orca\\agent-hooks\\antigravity-stop.cmd']
      const foreignCmdArgs = ['/c', 'C:\\team\\agent-hooks\\antigravity-stop.cmd']

      seed(
        `${JSON.stringify({
          'orca-status': {
            PreToolUse: [
              {
                matcher: '*',
                hooks: [
                  { type: 'command', command: psExe, args: psArgs, timeout: 10 },
                  { type: 'command', command: 'powershell.exe', args: safePsArgs, timeout: 15 },
                  { type: 'command', command: psExe, args: customPsArgs, timeout: 15 }
                ]
              }
            ],
            Stop: [
              { type: 'command', command: 'cmd.exe', args: orphanedCmdArgs, timeout: 10 },
              { type: 'command', command: 'cmd.exe', args: foreignCmdArgs, timeout: 15 }
            ]
          }
        })}\n`
      )

      await service.refreshManagedScripts()

      const after = JSON.parse(readFileSync(configPath(), 'utf8'))['orca-status']
      expect(after.PreToolUse[0].hooks[0]).not.toHaveProperty('args')
      expect(after.PreToolUse[0].hooks[0].command).toMatch(/if exist |-EncodedCommand /i)
      expect(after.PreToolUse[0].hooks[0].command).not.toBe(legacyReadToEnd)
      expect(after.PreToolUse[0].hooks[0].timeout).toBe(30)
      expect(after.PreToolUse[0].hooks[1]).toEqual({
        type: 'command',
        command: 'powershell.exe',
        args: safePsArgs,
        timeout: 15
      })
      expect(after.PreToolUse[0].hooks[2]).toEqual({
        type: 'command',
        command: psExe,
        args: customPsArgs,
        timeout: 15
      })
      expect(after.Stop[0]).not.toHaveProperty('args')
      expect(after.Stop[0].command).toMatch(/if exist |-EncodedCommand /i)
      expect(after.Stop[0].timeout).toBe(30)
      expect(after.Stop[1]).toEqual({
        type: 'command',
        command: 'cmd.exe',
        args: foreignCmdArgs,
        timeout: 15
      })
    } finally {
      Object.defineProperty(process, 'platform', { configurable: true, value: platform })
    }
  })
})

describe.skipIf(process.platform === 'win32')('Antigravity TUI state script payload limit', () => {
  const conversationId = 'a5b30f34-1bce-4a18-83e3-9a8fe817b262'
  const validPrefix = `{"agent_state":"idle","conversation_id":"${conversationId}"}`

  function runScript(input: string, id: string): boolean {
    const fakeBin = join(home.dir, 'bin')
    mkdirSync(fakeBin, { recursive: true })
    writeFileSync(
      join(fakeBin, 'curl'),
      '#!/bin/sh\ncat >/dev/null\nprintf posted >> "$ORCA_CURL_MARKER"\n',
      { mode: 0o755 }
    )
    const marker = join(home.dir, `curl-${id}`)
    const result = spawnSync('/bin/sh', ['-c', getAntigravityTuiStateScript('posix')], {
      input,
      encoding: 'utf8',
      env: {
        PATH: `${fakeBin}:/usr/bin:/bin`,
        HOME: home.dir,
        ORCA_CURL_MARKER: marker,
        ORCA_PANE_KEY: `pane-${id}`,
        ORCA_TAB_ID: 'tab-1',
        ORCA_WORKTREE_ID: 'wt-1',
        ORCA_AGENT_HOOK_ENV: 'test',
        ORCA_AGENT_HOOK_VERSION: '1',
        ORCA_AGENT_HOOK_ENDPOINT: join(home.dir, 'endpoint.env')
      }
    })
    expect(result.status).toBe(0)
    return existsSync(marker)
  }

  beforeEach(() => {
    writeFileSync(
      join(home.dir, 'endpoint.env'),
      'ORCA_AGENT_HOOK_PORT=43123\nORCA_AGENT_HOOK_TOKEN=test-token\n'
    )
  })

  it('does not post an oversized payload with one early newline', () => {
    const input = `\n${validPrefix}${'x'.repeat(65536 - validPrefix.length)}`
    expect(Buffer.byteLength(input)).toBe(65537)
    expect(runScript(input, 'early-newline')).toBe(false)
  })

  it('does not post an oversized payload with many newlines', () => {
    const input = `${validPrefix}${'x\n'.repeat(32769)}`
    expect(Buffer.byteLength(input)).toBeGreaterThan(65536)
    expect(runScript(input, 'many-newlines')).toBe(false)
  })

  it('still posts a small multiline idle payload', () => {
    const input = `{"agent_state":\n"idle",\n"conversation_id": "${conversationId}"}`
    expect(runScript(input, 'small-multiline')).toBe(true)
  })

  it('accepts a payload at the raw byte limit', () => {
    const prefix = `{"agent_state":"idle","conversation_id":"${conversationId}","pad":"`
    const suffix = '"}'
    const input = `${prefix}${'x'.repeat(65536 - prefix.length - suffix.length)}${suffix}`
    expect(Buffer.byteLength(input)).toBe(65536)
    expect(runScript(input, 'at-limit')).toBe(true)
  })
})
