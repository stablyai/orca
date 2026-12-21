import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Os from 'node:os'
import type * as HooksJsonWrite from '../agent-hooks/installation/configuration/hooks-json-write'
import * as agyGate from '../../shared/shell/launch/agents/agy-shell-function'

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
  const mod = await original<typeof HooksJsonWrite>()
  return { ...mod, writeHooksJson: vi.fn(mod.writeHooksJson) }
})

import { writeHooksJson } from '../agent-hooks/installation/configuration/hooks-json-write'
import { wrapWindowsHookCommand } from '../agent-hooks/installation/commands/windows-hook-command'
import { localDiskSftp } from '../agent-hooks/installation/remote/local-disk-sftp.test-fixture'
import { ANTIGRAVITY_EVENTS } from './hook-events'
import { MAX_ANTIGRAVITY_HOOK_TIMEOUT_SECONDS } from './hooks-json-bundle'
import { AntigravityHookService } from './hook-service'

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

let gateSpy: { mockRestore(): void } | undefined

beforeEach(() => {
  gateSpy = vi.spyOn(agyGate, 'agyProfileRoutingEnabled').mockReturnValue(false)
  home.dir = mkdtempSync(join(tmpdir(), 'antigravity-entry-refresh-'))
})

afterEach(() => {
  gateSpy?.mockRestore()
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

  it('uses a 30 s Windows default, upgrades legacy 10 s, preserves valid int32 timeouts, and repairs malformed or missing timeouts on refresh and reinstall', async () => {
    const platform = process.platform
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    try {
      const service = new AntigravityHookService()
      service.setWindowsRuntimePathProvider(async () => 'C:\\Orca\\Orca.exe')
      expect((await service.install()).state).toBe('installed')

      const installed = JSON.parse(readFileSync(configPath(), 'utf8'))
      const bundle = installed['orca-status']
      for (const event of ANTIGRAVITY_EVENTS) {
        const entry =
          event.schema === 'tool' ? bundle[event.eventName][0].hooks[0] : bundle[event.eventName][0]
        expect(entry.timeout, event.eventName).toBe(30)
      }

      // Exercise legacy 10 s upgrade, custom valid int32 values (25, 45, INT32_MAX),
      // malformed values (INT32_MAX + 1, 30.5, "45", 0, -1), missing timeout, and user timeout.
      bundle.PreInvocation[0].timeout = 25
      bundle.PostInvocation[0].timeout = 10
      bundle.Stop[0].timeout = MAX_ANTIGRAVITY_HOOK_TIMEOUT_SECONDS
      bundle.PreToolUse[0].hooks.unshift({ type: 'command', command: 'echo user', timeout: 120 })
      bundle.PreToolUse[0].hooks[1].timeout = MAX_ANTIGRAVITY_HOOK_TIMEOUT_SECONDS + 1
      delete bundle.PostToolUse[0].hooks[0].timeout
      writeFileSync(configPath(), `${JSON.stringify(installed, null, 2)}\n`)

      await service.refreshManagedScripts()
      const afterRefresh = JSON.parse(readFileSync(configPath(), 'utf8'))['orca-status']
      expect(afterRefresh.PreInvocation[0].timeout).toBe(25)
      expect(afterRefresh.PostInvocation[0].timeout).toBe(30)
      expect(afterRefresh.Stop[0].timeout).toBe(MAX_ANTIGRAVITY_HOOK_TIMEOUT_SECONDS)
      expect(afterRefresh.PreToolUse[0].hooks[0]).toEqual({
        type: 'command',
        command: 'echo user',
        timeout: 120
      })
      expect(afterRefresh.PreToolUse[0].hooks[1].timeout).toBe(30)
      expect(afterRefresh.PostToolUse[0].hooks[0].timeout).toBe(30)

      // Repair float, string, zero, and negative timeouts on refresh, then verify reinstall keeps valid custom values.
      for (const bad of [30.5, '45', 0, -1]) {
        const next = JSON.parse(readFileSync(configPath(), 'utf8'))
        next['orca-status'].PostInvocation[0].timeout = bad
        writeFileSync(configPath(), `${JSON.stringify(next, null, 2)}\n`)
        await service.refreshManagedScripts()
        expect(
          JSON.parse(readFileSync(configPath(), 'utf8'))['orca-status'].PostInvocation[0].timeout,
          String(bad)
        ).toBe(30)
      }

      const beforeReinstall = JSON.parse(readFileSync(configPath(), 'utf8'))
      beforeReinstall['orca-status'].PostInvocation[0].timeout =
        MAX_ANTIGRAVITY_HOOK_TIMEOUT_SECONDS + 1
      beforeReinstall['orca-status'].PreToolUse[0].hooks[1].timeout = 45
      writeFileSync(configPath(), `${JSON.stringify(beforeReinstall, null, 2)}\n`)

      expect((await service.install()).state).toBe('installed')
      const afterReinstall = JSON.parse(readFileSync(configPath(), 'utf8'))['orca-status']
      expect(afterReinstall.PreInvocation[0].timeout).toBe(25)
      expect(afterReinstall.PostInvocation[0].timeout).toBe(30)
      expect(afterReinstall.Stop[0].timeout).toBe(MAX_ANTIGRAVITY_HOOK_TIMEOUT_SECONDS)
      expect(afterReinstall.PreToolUse).toEqual([
        { matcher: '*', hooks: [{ type: 'command', command: 'echo user', timeout: 120 }] },
        { matcher: '*', hooks: [expect.objectContaining({ timeout: 45 })] }
      ])
      expect(afterReinstall.PostToolUse[0].hooks[0].timeout).toBe(30)

      // Stale legacy PowerShell entries (both single-command and split args form) refresh cleanly
      // in one pass, upgrading timeout 10 -> 30 and filling missing timeout without overlapping edits.
      const legacyPs = wrapWindowsHookCommand(
        'C:\\old\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd'
      )
      const [psExe, ...psArgs] = legacyPs.split(' ')
      seed(
        `{"orca-status":{"PreToolUse":[{"matcher":"*","hooks":[{"type":"command","command":${JSON.stringify(legacyPs)},"timeout":10},{"type":"command","command":${JSON.stringify(psExe)},"args":${JSON.stringify(psArgs)}}]}]}}\n`
      )
      await service.refreshManagedScripts()
      const upgradedHooks = JSON.parse(readFileSync(configPath(), 'utf8'))['orca-status']
        .PreToolUse[0].hooks
      expect(upgradedHooks[0].timeout).toBe(30)
      expect(upgradedHooks[0].command).not.toBe(legacyPs)
      expect(upgradedHooks[1].timeout).toBe(30)
      expect(upgradedHooks[1]).not.toHaveProperty('args')
      expect(upgradedHooks[1].command).toBe(upgradedHooks[0].command)
    } finally {
      Object.defineProperty(process, 'platform', { configurable: true, value: platform })
    }
  })

  it('keeps 10 s POSIX default while preserving custom valid int32 timeouts (including lower values) across reinstall', async () => {
    const platform = process.platform
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
    try {
      const service = new AntigravityHookService()
      expect((await service.install()).state).toBe('installed')
      const installed = JSON.parse(readFileSync(configPath(), 'utf8'))
      expect(installed['orca-status'].PreInvocation[0].timeout).toBe(10)
      expect(installed['orca-status'].PreToolUse[0].hooks[0].timeout).toBe(10)

      installed['orca-status'].PreInvocation[0].timeout = 5
      installed['orca-status'].PostInvocation[0].timeout = MAX_ANTIGRAVITY_HOOK_TIMEOUT_SECONDS + 1
      installed['orca-status'].Stop[0].timeout = MAX_ANTIGRAVITY_HOOK_TIMEOUT_SECONDS
      installed['orca-status'].PreToolUse[0].hooks[0].timeout = 35
      writeFileSync(configPath(), `${JSON.stringify(installed, null, 2)}\n`)

      expect((await service.install()).state).toBe('installed')
      const afterReinstall = JSON.parse(readFileSync(configPath(), 'utf8'))['orca-status']
      expect(afterReinstall.PreInvocation[0].timeout).toBe(5)
      expect(afterReinstall.PostInvocation[0].timeout).toBe(10)
      expect(afterReinstall.Stop[0].timeout).toBe(MAX_ANTIGRAVITY_HOOK_TIMEOUT_SECONDS)
      expect(afterReinstall.PreToolUse[0].hooks[0].timeout).toBe(35)
    } finally {
      Object.defineProperty(process, 'platform', { configurable: true, value: platform })
    }
  })

  it('preserves a concurrent user edit during local install and fails cleanly without clobbering sustained edits', async () => {
    const service = new AntigravityHookService()
    expect((await service.install()).state).toBe('installed')
    const initial = JSON.parse(readFileSync(configPath(), 'utf8'))
    initial['orca-status'].PreInvocation[0].command = oldCommand
    writeFileSync(configPath(), `${JSON.stringify(initial, null, 2)}\n`)

    const read = vi.mocked(fsPromises.readFile).getMockImplementation()!
    let injected = false
    vi.mocked(fsPromises.readFile).mockImplementation(async (...args) => {
      if (args[0] === configPath() && !injected) {
        injected = true
        const userEdit = JSON.parse(readFileSync(configPath(), 'utf8'))
        userEdit['user-task'] = { Stop: [{ type: 'command', command: 'echo user-task' }] }
        userEdit['orca-status'].Stop[0].timeout = 90
        writeFileSync(configPath(), `${JSON.stringify(userEdit, null, 2)}\n`)
      }
      return read(...args)
    })

    const result = await service.install()
    expect(injected).toBe(true)
    expect(result.state).toBe('installed')
    const merged = JSON.parse(readFileSync(configPath(), 'utf8'))
    expect(merged['user-task']).toEqual({ Stop: [{ type: 'command', command: 'echo user-task' }] })
    expect(merged['orca-status'].PreInvocation[0].command).not.toBe(oldCommand)
    expect(merged['orca-status'].Stop[0].timeout).toBe(90)

    // Sustained concurrent writes exhaust retries and return a race error without clobbering user bytes.
    let counter = 0
    vi.mocked(fsPromises.readFile).mockImplementation(async (...args) => {
      if (args[0] === configPath()) {
        counter += 1
        writeFileSync(
          configPath(),
          JSON.stringify({ 'user-task': { Stop: [{ command: `echo edit-${counter}` }] } }, null, 2)
        )
      }
      return read(...args)
    })

    const conflict = await service.install()
    expect(counter).toBe(3)
    expect(conflict).toMatchObject({ state: 'error' })
    expect(JSON.parse(readFileSync(configPath(), 'utf8'))).toEqual({
      'user-task': { Stop: [{ command: `echo edit-${counter}` }] }
    })
  })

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

  it('aborts local install when shouldContinue flips false mid-publish even if user-only hooks.json is unchanged', async () => {
    const userOnly =
      '{ "user-task": { "Stop": [{ "type": "command", "command": "echo keep" }] } }\n'
    seed(userOnly)
    const service = new AntigravityHookService()
    const read = vi.mocked(fsPromises.readFile).getMockImplementation()!
    let enabled = true
    vi.mocked(fsPromises.readFile).mockImplementation(async (...args) => {
      if (args[0] === configPath()) {
        // Consent revoked and remove() ran on a user-only file, leaving bytes identical.
        enabled = false
      }
      return read(...args)
    })

    const status = await service.install({ shouldContinue: () => enabled })
    expect(status.state).toBe('not_installed')
    expect(readFileSync(configPath(), 'utf8')).toBe(userOnly)
    expect(existsSync(`${configPath()}.bak`)).toBe(false)

    // Racing install() and remove() with consent revocation must end uninstalled.
    enabled = true
    const installPromise = service.install({ shouldContinue: () => enabled })
    enabled = false
    const removeStatus = await service.remove()
    await installPromise
    expect(removeStatus.state).toBe('not_installed')
    expect(service.getStatus().state).toBe('not_installed')
    expect(JSON.parse(readFileSync(configPath(), 'utf8'))).toEqual({
      'user-task': { Stop: [{ type: 'command', command: 'echo keep' }] }
    })
  })

  it('repairs non-canonical integer tokens, duplicate timeout keys, and preserves case-insensitive Command and last-wins Timeout on refresh and reinstall', async () => {
    const platform = process.platform
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    try {
      const service = new AntigravityHookService()
      service.setWindowsRuntimePathProvider(async () => 'C:\\Orca\\Orca.exe')
      expect((await service.install()).state).toBe('installed')
      const current = JSON.parse(readFileSync(configPath(), 'utf8'))['orca-status']
      const preCmd = JSON.stringify(current.PreInvocation[0].command)
      const postCmd = JSON.stringify(current.PostInvocation[0].command)
      const stopCmd = JSON.stringify(current.Stop[0].command)
      const legacyPs = wrapWindowsHookCommand(
        'C:\\old\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd'
      )
      const [psExe, ...psArgs] = legacyPs.split(' ')
      const postToolCmd = JSON.stringify(current.PostToolUse[0].hooks[0].command)

      seed(
        `{ "orca-status": {\n` +
          `  "PreInvocation": [{"type":"command","Command":${preCmd},"timeout":45.0}],\n` +
          `  "PostInvocation": [{"type":"command","command":${postCmd},"timeout":4.5e1}],\n` +
          `  "Stop": [{"type":"command","command":${stopCmd},"Timeout":15,"TIMEOUT":55}],\n` +
          `  "PreToolUse": [{"matcher":"*","hooks":[{"type":"command","Command":${JSON.stringify(psExe)},"timeout":"45","args":${JSON.stringify(psArgs)},"timeout":30}]}],\n` +
          `  "PostToolUse": [{"matcher":"*","hooks":[{"type":"command","command":${postToolCmd},"Timeout":75,"timeout":40}]}]\n` +
          `} }\n`
      )

      await service.refreshManagedScripts()
      const refreshedRaw = readFileSync(configPath(), 'utf8')
      expect(refreshedRaw).not.toContain('45.0')
      expect(refreshedRaw).not.toContain('4.5e1')
      expect(refreshedRaw).not.toContain('"Timeout"')
      expect(refreshedRaw).not.toContain('"TIMEOUT"')
      expect(refreshedRaw).not.toContain('"Command"')
      expect(refreshedRaw).not.toContain('"timeout":"45"')
      const refreshed = JSON.parse(refreshedRaw)['orca-status']
      expect(refreshed.PreInvocation[0].timeout).toBe(45)
      expect(refreshed.PostInvocation[0].timeout).toBe(45)
      expect(refreshed.Stop[0].timeout).toBe(55)
      expect(refreshed.PreToolUse[0].hooks[0].timeout).toBe(30)
      expect(refreshed.PreToolUse[0].hooks[0]).not.toHaveProperty('args')
      expect(refreshed.PostToolUse[0].hooks[0].timeout).toBe(40)

      // Also verify case-insensitive "Command" deduplication and last-wins "Timeout"/"TIMEOUT" through install().
      seed(
        `{ "orca-status": { "Stop": [{"type":"command","Command":${stopCmd},"Timeout":15,"TIMEOUT":65}], "PreToolUse": [{"matcher":"*","hooks":[{"type":"command","Command":${JSON.stringify(current.PreToolUse[0].hooks[0].command)},"Timeout":20,"TIMEOUT":70}]}] } }\n`
      )
      expect((await service.install()).state).toBe('installed')
      const reinstalled = JSON.parse(readFileSync(configPath(), 'utf8'))['orca-status']
      expect(reinstalled.Stop).toHaveLength(1)
      expect(reinstalled.Stop[0].timeout).toBe(65)
      expect(reinstalled.Stop[0]).not.toHaveProperty('Timeout')
      expect(reinstalled.Stop[0]).not.toHaveProperty('Command')
      expect(reinstalled.PreToolUse).toHaveLength(1)
      expect(reinstalled.PreToolUse[0].hooks).toHaveLength(1)
      expect(reinstalled.PreToolUse[0].hooks[0].timeout).toBe(70)
    } finally {
      Object.defineProperty(process, 'platform', { configurable: true, value: platform })
    }
  })

  it('ignores user hooks with custom args, skips null array entries on refresh, and follows raw key order for repeated mixed-case Command/Timeout', async () => {
    const service = new AntigravityHookService()
    // 1. Nested user hook with stale Orca launcher path + custom args must NOT be treated as managed.
    seed(
      `{"orca-status":{"PreToolUse":[{"matcher":"*","hooks":[{"type":"command","command":${JSON.stringify(oldCommand)},"args":["--custom"]}]}]}}\n`
    )
    expect(service.getStatus()).toMatchObject({
      state: 'not_installed',
      managedHooksPresent: false
    })
    expect((await service.install()).state).toBe('installed')
    expect(JSON.parse(readFileSync(configPath(), 'utf8'))['orca-status'].PreToolUse).toEqual([
      {
        matcher: '*',
        hooks: [{ type: 'command', command: oldCommand, args: ['--custom'] }]
      },
      expect.objectContaining({ matcher: '*' })
    ])

    // 2. Null entries in direct/nested arrays must not throw during refreshManagedScripts.
    seedWindowsLaunchers()
    seed(
      `{"orca-status":{"Stop":[null,{"type":"command","command":${JSON.stringify(oldCommand)},"timeout":10}],"PreToolUse":[null,{"matcher":"*","hooks":[null,{"type":"command","command":${JSON.stringify(oldCommand)},"timeout":10}]}]}}\n`
    )
    await expect(service.refreshManagedScripts()).resolves.toBeUndefined()
    const afterNullRefresh = JSON.parse(readFileSync(configPath(), 'utf8'))['orca-status']
    expect(afterNullRefresh.Stop[0]).toBeNull()
    expect(afterNullRefresh.Stop[1].command).not.toBe(oldCommand)
    expect(afterNullRefresh.PreToolUse[1].hooks[1].command).not.toBe(oldCommand)

    // 3. Repeated mixed-case keys follow raw token order (Go encoding/json semantics), not JSON.parse order.
    seed(
      `{"orca-status":{"Stop":[{"Command":"echo first","COMMAND":${JSON.stringify(oldCommand)},"Command":"echo user"}]}}\n`
    )
    expect(service.getStatus()).toMatchObject({
      state: 'not_installed',
      managedHooksPresent: false
    })
    expect((await service.remove()).state).toBe('not_installed')
    expect(readFileSync(configPath(), 'utf8')).toContain('"echo user"')
    expect((await service.install()).state).toBe('installed')
    const afterMixedInstall = JSON.parse(readFileSync(configPath(), 'utf8'))['orca-status']
    expect(afterMixedInstall.Stop).toHaveLength(2)
    expect(afterMixedInstall.Stop[0].Command).toBe('echo user')

    // Repeated mixed-case Timeout: raw order Timeout:15, TIMEOUT:45, Timeout:70 -> 70 on both refresh and install.
    seed(
      `{"orca-status":{"Stop":[{"type":"command","command":${JSON.stringify(oldCommand)},"Timeout":15,"TIMEOUT":45,"Timeout":70}]}}\n`
    )
    await service.refreshManagedScripts()
    expect(JSON.parse(readFileSync(configPath(), 'utf8'))['orca-status'].Stop[0].timeout).toBe(70)
    seed(
      `{"orca-status":{"Stop":[{"type":"command","command":${JSON.stringify(oldCommand)},"Timeout":15,"TIMEOUT":45,"Timeout":70}]}}\n`
    )
    expect((await service.install()).state).toBe('installed')
    expect(JSON.parse(readFileSync(configPath(), 'utf8'))['orca-status'].Stop[0].timeout).toBe(70)
  })

  it('follows true Go last-key-wins order, case-insensitive Args, and field-level deletion on remove', async () => {
    const service = new AntigravityHookService()
    seedWindowsLaunchers()

    // 1. Later "Command" overrides earlier lowercase "command".
    const laterCommandRaw = `{"orca-status":{"Stop":[{"command":${JSON.stringify(oldCommand)},"Command":"echo user"}]}}\n`
    seed(laterCommandRaw)
    expect(service.getStatus()).toMatchObject({
      state: 'not_installed',
      managedHooksPresent: false
    })
    await service.refreshManagedScripts()
    expect(readFileSync(configPath(), 'utf8')).toBe(laterCommandRaw)
    expect((await service.remove()).state).toBe('not_installed')
    expect(readFileSync(configPath(), 'utf8')).toBe(laterCommandRaw)
    expect((await service.install()).state).toBe('installed')
    const afterLaterCmdInstall = JSON.parse(readFileSync(configPath(), 'utf8'))['orca-status'].Stop
    expect(afterLaterCmdInstall).toHaveLength(2)
    expect(afterLaterCmdInstall[0]).toEqual({ command: oldCommand, Command: 'echo user' })

    // 2. Later "Timeout" overrides earlier lowercase "timeout" on both refresh and install.
    const laterTimeoutRaw = `{"orca-status":{"Stop":[{"type":"command","command":${JSON.stringify(oldCommand)},"timeout":15,"Timeout":70}]}}\n`
    seed(laterTimeoutRaw)
    await service.refreshManagedScripts()
    expect(JSON.parse(readFileSync(configPath(), 'utf8'))['orca-status'].Stop[0].timeout).toBe(70)
    seed(laterTimeoutRaw)
    expect((await service.install()).state).toBe('installed')
    expect(JSON.parse(readFileSync(configPath(), 'utf8'))['orca-status'].Stop[0].timeout).toBe(70)

    // 3. Case-insensitive "Args" on nested hooks is respected across status, refresh, remove, and install.
    const upperArgsRaw = `{"orca-status":{"PreToolUse":[{"matcher":"*","hooks":[{"type":"command","Command":${JSON.stringify(oldCommand)},"Args":["--custom"]}]}]}}\n`
    seed(upperArgsRaw)
    expect(service.getStatus()).toMatchObject({
      state: 'not_installed',
      managedHooksPresent: false
    })
    await service.refreshManagedScripts()
    expect(readFileSync(configPath(), 'utf8')).toBe(upperArgsRaw)
    expect((await service.remove()).state).toBe('not_installed')
    expect(readFileSync(configPath(), 'utf8')).toBe(upperArgsRaw)
    expect((await service.install()).state).toBe('installed')
    expect(JSON.parse(readFileSync(configPath(), 'utf8'))['orca-status'].PreToolUse[0]).toEqual({
      matcher: '*',
      hooks: [{ type: 'command', Command: oldCommand, Args: ['--custom'] }]
    })

    // 4. Field-level deletion: remove() strips managed command while preserving sibling user bash field.
    seed(
      `{"orca-status":{"Stop":[{"command":${JSON.stringify(oldCommand)},"bash":"echo mine"}]}}\n`
    )
    expect(service.getStatus()).toMatchObject({ state: 'partial', managedHooksPresent: true })
    expect(await service.remove()).toMatchObject({
      state: 'not_installed',
      managedHooksPresent: false
    })
    expect(JSON.parse(readFileSync(configPath(), 'utf8'))['orca-status'].Stop).toEqual([
      { bash: 'echo mine' }
    ])
  })

  it('protects direct entries with custom Args, preserves later Hooks arrays, and ignores null command/timeout overrides', async () => {
    const service = new AntigravityHookService()
    seedWindowsLaunchers()

    // 1. Direct Stop entry with custom Args must be protected identically to nested hooks.
    const directArgsRaw = `{"orca-status":{"Stop":[{"Command":${JSON.stringify(oldCommand)},"Args":["--custom"]}]}}\n`
    seed(directArgsRaw)
    expect(service.getStatus()).toMatchObject({
      state: 'not_installed',
      managedHooksPresent: false
    })
    await service.refreshManagedScripts()
    expect(readFileSync(configPath(), 'utf8')).toBe(directArgsRaw)
    expect((await service.remove()).state).toBe('not_installed')
    expect(readFileSync(configPath(), 'utf8')).toBe(directArgsRaw)
    expect((await service.install()).state).toBe('installed')
    expect(JSON.parse(readFileSync(configPath(), 'utf8'))['orca-status'].Stop[0]).toEqual({
      Command: oldCommand,
      Args: ['--custom']
    })

    // 2. Later case-insensitive "Hooks" array overrides earlier "hooks" and preserves user hooks.
    const laterHooksRaw = `{"orca-status":{"PreToolUse":[{"matcher":"*","hooks":[{"command":"echo earlier","Command":${JSON.stringify(oldCommand)}}],"Hooks":[{"command":"echo mine"}]}]}}\n`
    seed(laterHooksRaw)
    expect(service.getStatus()).toMatchObject({
      state: 'not_installed',
      managedHooksPresent: false
    })
    await service.refreshManagedScripts()
    expect(readFileSync(configPath(), 'utf8')).toBe(laterHooksRaw)
    expect((await service.remove()).state).toBe('not_installed')
    expect(readFileSync(configPath(), 'utf8')).toBe(laterHooksRaw)
    expect((await service.install()).state).toBe('installed')
    expect(JSON.parse(readFileSync(configPath(), 'utf8'))['orca-status'].PreToolUse[0]).toEqual({
      matcher: '*',
      hooks: [{ command: 'echo earlier', Command: oldCommand }],
      Hooks: [{ command: 'echo mine' }]
    })

    // 3. JSON null on Command / Timeout is a Go encoding/json no-op (does not hide stale command or wipe timeout).
    const nullOverrideRaw = `{"orca-status":{"Stop":[{"type":"command","command":${JSON.stringify(oldCommand)},"Command":null,"timeout":65,"Timeout":null}]}}\n`
    seed(nullOverrideRaw)
    expect(service.getStatus()).toMatchObject({ state: 'partial', managedHooksPresent: true })
    await service.refreshManagedScripts()
    const afterNullOverrideRefresh = JSON.parse(readFileSync(configPath(), 'utf8'))['orca-status']
      .Stop[0]
    expect(afterNullOverrideRefresh.command).not.toBe(oldCommand)
    expect(afterNullOverrideRefresh).not.toHaveProperty('Command')
    expect(afterNullOverrideRefresh.timeout).toBe(65)
    expect(afterNullOverrideRefresh).not.toHaveProperty('Timeout')

    seed(nullOverrideRaw)
    expect(await service.remove()).toMatchObject({
      state: 'not_installed',
      managedHooksPresent: false
    })
    expect(JSON.parse(readFileSync(configPath(), 'utf8'))).toEqual({})

    seed(nullOverrideRaw)
    expect((await service.install()).state).toBe('installed')
    const afterNullOverrideInstall = JSON.parse(readFileSync(configPath(), 'utf8'))['orca-status']
      .Stop
    expect(afterNullOverrideInstall).toHaveLength(1)
    expect(afterNullOverrideInstall[0].timeout).toBe(65)
  })

  it('upgrades bare Windows .cmd entries on install and startup refresh even when ~/.orca/agent-hooks is missing, and removes them cleanly', async () => {
    const platform = process.platform
    const previousRoot = process.env.SystemRoot
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    try {
      const service = new AntigravityHookService()
      const runtimeProvider = vi.fn(async () => 'C:\\Orca\\Orca.exe')
      service.setWindowsRuntimePathProvider(runtimeProvider)
      const barePreTool = 'C:/Users/alice/.orca/agent-hooks/antigravity-pre-tool-use.cmd'
      const bareStop = 'C:/Users/alice/.orca/agent-hooks/antigravity-stop.cmd'
      const foreignStop = 'C:/team/agent-hooks/antigravity-stop.cmd'
      const legacyReadToEndPreTool = wrapWindowsHookCommand(
        'C:\\Users\\Jane Doe\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd'
      )
      seed(
        `${JSON.stringify({
          'orca-status': {
            PreToolUse: [
              {
                matcher: '*',
                hooks: [
                  { type: 'command', command: 'echo user-pre-tool', timeout: 15 },
                  { type: 'command', command: barePreTool, timeout: 10 },
                  { type: 'command', command: legacyReadToEndPreTool, timeout: 10 }
                ]
              }
            ],
            Stop: [
              { type: 'command', command: foreignStop, timeout: 15 },
              { type: 'command', command: bareStop, timeout: 10 }
            ]
          }
        })}\n`
      )

      // Startup refresh repairs orphaned bare and ReadToEnd PowerShell Orca entries even when
      // ~/.orca/agent-hooks is absent, without resolving the runtime path or touching non-.orca paths.
      await service.refreshManagedScripts()
      expect(runtimeProvider).not.toHaveBeenCalled()
      const afterOrphanRefresh = JSON.parse(readFileSync(configPath(), 'utf8'))['orca-status']
      expect(afterOrphanRefresh.PreToolUse[0].hooks[0]).toEqual({
        type: 'command',
        command: 'echo user-pre-tool',
        timeout: 15
      })
      expect(afterOrphanRefresh.PreToolUse[0].hooks[1].command).not.toBe(barePreTool)
      expect(afterOrphanRefresh.PreToolUse[0].hooks[1].command).toMatch(
        /if exist |-EncodedCommand /i
      )
      expect(afterOrphanRefresh.PreToolUse[0].hooks[2].command).not.toBe(legacyReadToEndPreTool)
      expect(afterOrphanRefresh.Stop[0]).toEqual({
        type: 'command',
        command: foreignStop,
        timeout: 15
      })
      expect(afterOrphanRefresh.Stop[1].command).not.toBe(bareStop)
      expect(afterOrphanRefresh.Stop[1].command).toMatch(/if exist |-EncodedCommand /i)

      // Spaced SystemRoot install is idempotent and cleanly removable.
      process.env.SystemRoot = 'D:\\Custom Windows'
      expect((await service.install()).state).toBe('installed')
      expect((await service.install()).state).toBe('installed')
      const installed = JSON.parse(readFileSync(configPath(), 'utf8'))['orca-status']
      expect(installed.Stop).toHaveLength(1)
      expect(service.getStatus()).toMatchObject({ state: 'installed', managedHooksPresent: true })
      expect(await service.remove()).toMatchObject({
        state: 'not_installed',
        managedHooksPresent: false
      })
      expect(JSON.parse(readFileSync(configPath(), 'utf8'))).toEqual({
        'orca-status': {
          PreToolUse: [
            {
              matcher: '*',
              hooks: [{ type: 'command', command: 'echo user-pre-tool', timeout: 15 }]
            }
          ]
        }
      })
    } finally {
      Object.defineProperty(process, 'platform', { configurable: true, value: platform })
      if (previousRoot === undefined) {
        delete process.env.SystemRoot
      } else {
        process.env.SystemRoot = previousRoot
      }
    }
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
