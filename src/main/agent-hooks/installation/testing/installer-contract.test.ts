import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  chmodSync
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcessSync } from '@orca/process-host'
import { POSIX_HOOK_ASYNC_FLAG, wrapPosixHookCommand } from '../commands/posix-hook-command'
import { wrapWindowsHookCommand } from '../commands/windows-hook-command'
import { writeHooksJson } from '../configuration/hooks-json-write'
import type { HooksConfig } from '../configuration/hook-config-schema'
import '../scripts/hook-post-command'
import {
  wrapRuntimeHomeHookCommand,
  wrapRuntimeHomePosixHookCommand
} from '../commands/runtime-home-hook-command'
import { getPosixManagedCommand as getCursorPosixManagedCommand } from '../../../cursor/hook-script'
import { getPosixManagedCommand as getCopilotPosixManagedCommand } from '../../../copilot/copilot-managed-hook-definitions'
import { getAntigravityPosixManagedCommand } from '../../../antigravity/hook-command'
import { ANTIGRAVITY_EVENTS } from '../../../antigravity/hook-events'
import { getAntigravityTuiStatePosixCommand } from '../../../antigravity/tui-state-settings'

// Windows file symlinks need elevation, and a junction can only link a directory.
const itFileLinks = it.skipIf(process.platform === 'win32')

let tmpDir: string
let configPath: string

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'orca-installer-utils-test-'))
  configPath = join(tmpDir, 'settings.json')
})

afterEach(() => {
  if (tmpDir && existsSync(tmpDir) && realpathSync(tmpDir) !== realpathSync(homedir())) {
    rmSync(tmpDir, { recursive: true, force: true })
  }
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

  it('is a no-op (does not rotate .bak) when the serialized content is unchanged', () => {
    const config = stopHookConfig('foo')
    writeHooksJson(configPath, config)
    // First write had no prior file, so no .bak should exist.
    expect(existsSync(`${configPath}.bak`)).toBe(false)

    // Writing identical content must not create or rotate the .bak file.
    writeHooksJson(configPath, config)
    expect(existsSync(`${configPath}.bak`)).toBe(false)

    // A second distinct write must still produce a .bak from the prior content,
    // proving the no-op only triggers on byte-identical content.
    const updated = stopHookConfig('bar')
    writeHooksJson(configPath, updated)
    const bak = JSON.parse(readFileSync(`${configPath}.bak`, 'utf-8'))
    expect(bak).toEqual(config)
  })
})

const ISOLATED_HOME_VARS = ['HOME', 'USERPROFILE', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR'] as const

function buildIsolatedEnv(
  privateHome: string,
  overrides: Record<string, string | undefined> = {}
): Record<string, string> {
  const realHome = realpathSync(homedir())
  if (!privateHome || !existsSync(privateHome)) {
    throw new Error('Refusing to run hook test without an existing isolated home directory')
  }
  const stat = lstatSync(privateHome)
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error('Refusing to run hook test against symlinked or non-directory home')
  }
  const resolvedPrivate = realpathSync(privateHome)
  if (resolvedPrivate === realHome) {
    throw new Error('Refusing to run hook test against real home directory')
  }
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (
      value !== undefined &&
      key !== 'ORCA_PANE_KEY' &&
      key !== 'ORCA_AGENT_PANE' &&
      key !== 'ORCA_AGENT_HOOK_ENDPOINT' &&
      key !== 'ORCA_AGENT_HOOK_PORT' &&
      key !== 'ORCA_AGENT_HOOK_TOKEN'
    ) {
      env[key] = value
    }
  }
  for (const key of ISOLATED_HOME_VARS) {
    env[key] = resolvedPrivate
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) {
      delete env[key]
    } else {
      env[key] = value
    }
  }
  for (const key of ISOLATED_HOME_VARS) {
    const val = env[key]
    if (!val || !existsSync(val)) {
      throw new Error(`Refusing to run hook test with missing ${key}`)
    }
    if (lstatSync(val).isSymbolicLink()) {
      throw new Error(`Refusing to run hook test with symlinked ${key}`)
    }
    const resolvedVal = realpathSync(val)
    if (resolvedVal === realHome || resolvedVal !== resolvedPrivate) {
      throw new Error(`Refusing to run hook test with mismatched or real-home ${key}`)
    }
  }
  return env
}

/** Runs `/bin/sh -c` while keeping stdin open until exit, proving the command never waits on stdin. */
function runShWithHeldOpenStdin(
  command: string,
  env: Record<string, string>
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn('/bin/sh', ['-c', command], {
      env,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`Timed out waiting for held-open stdin exit: ${command}`))
    }, 3000)
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      child.stdin.destroy()
      resolve({ code, stdout, stderr })
    })
  })
}

/** Runs `/bin/sh -c` fed 1 MiB through a real OS pipe and fails if the writer gets SIGPIPE (status != 0). */
function runShWithLargeStdin(
  command: string,
  env: Record<string, string>,
  statusFile: string
): { code: number | null; stdout: string; stderr: string; writerStatus: string } {
  const result = runProcessSync({
    program: '/bin/sh',
    args: [
      '-c',
      '(dd if=/dev/zero bs=65536 count=16 2>/dev/null; printf "%s" "$?" > "$2") | /bin/sh -c "$1"',
      '--',
      command,
      statusFile
    ],
    env,
    timeoutMs: 5000
  })
  return {
    code: result.code,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
    writerStatus: existsSync(statusFile) ? readFileSync(statusFile, 'utf8') : ''
  }
}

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
        env: buildIsolatedEnv(tmpDir, { ORCA_PANE_KEY: 'tab-1:leaf-1' }),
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
        env: buildIsolatedEnv(tmpDir, {
          ORCA_PANE_KEY: 'tab-1:leaf-1',
          ORCA_COPILOT_HOOK_EVENT: 'parent-value'
        }),
        timeoutMs: 5000
      })
      expect(result.code).toBe(0)
      expect(result.stdout).toBe(`${event}\nparent-value`)
      expect(result.stderr).toBe('')
    }
  )

  it.skipIf(process.platform === 'win32')(
    'writes the fallback response and drains 1 MiB stdin without EPIPE when the script is missing inside an Orca pane',
    () => {
      const stopEvent = ANTIGRAVITY_EVENTS.find((e) => e.eventName === 'Stop')!
      const inPaneEnv = buildIsolatedEnv(tmpDir, { ORCA_PANE_KEY: 'tab-1:leaf-1' })
      const missing = join(tmpDir, 'does-not-exist.sh')
      const cases = [
        {
          label: 'gemini {}',
          command: wrapPosixHookCommand(missing, {}, { fallbackStdout: '{}' }),
          expectedStdout: '{}\n'
        },
        {
          label: 'copilot {}',
          command: getCopilotPosixManagedCommand(missing, 'SessionStart'),
          expectedStdout: '{}\n'
        },
        {
          label: 'cursor beforeSubmitPrompt',
          command: getCursorPosixManagedCommand(missing, 'beforeSubmitPrompt'),
          expectedStdout: '{"continue":true}\n'
        },
        {
          label: 'antigravity Stop',
          command: getAntigravityPosixManagedCommand(missing, stopEvent),
          expectedStdout: '{"decision":""}\n'
        }
      ]
      for (const [idx, { label, command, expectedStdout }] of cases.entries()) {
        const result = runShWithLargeStdin(command, inPaneEnv, join(tmpDir, `writer-${idx}.status`))
        expect(result, label).toEqual({
          code: 0,
          stdout: expectedStdout,
          stderr: '',
          writerStatus: '0'
        })
      }
    }
  )

  it.skipIf(process.platform === 'win32')(
    'exits before reading held-open stdin on silent launchers and emits exact neutral replies outside Orca across launchers',
    async () => {
      const markerPath = join(tmpDir, 'ran.marker')
      const scriptPath = join(tmpDir, 'hook.sh')
      writeFileSync(scriptPath, `#!/bin/sh\nprintf ran > ${JSON.stringify(markerPath)}\nexit 9\n`, {
        mode: 0o755
      })
      const stopEvent = ANTIGRAVITY_EVENTS.find((e) => e.eventName === 'Stop')!
      const preToolEvent = ANTIGRAVITY_EVENTS.find((e) => e.eventName === 'PreToolUse')!
      const preInvEvent = ANTIGRAVITY_EVENTS.find((e) => e.eventName === 'PreInvocation')!
      const silentCases = [
        { label: 'silent default', command: wrapPosixHookCommand(scriptPath) },
        {
          label: 'antigravity PreToolUse',
          command: getAntigravityPosixManagedCommand(scriptPath, preToolEvent)
        },
        {
          label: 'antigravity TUI state',
          command: getAntigravityTuiStatePosixCommand(scriptPath)
        }
      ]
      const replyCases = [
        {
          label: 'gemini {}',
          command: wrapPosixHookCommand(scriptPath, {}, { fallbackStdout: '{}' }),
          expectedStdout: '{}\n'
        },
        {
          label: 'copilot {}',
          command: getCopilotPosixManagedCommand(scriptPath, 'SessionStart'),
          expectedStdout: '{}\n'
        },
        {
          label: 'cursor beforeSubmitPrompt',
          command: getCursorPosixManagedCommand(scriptPath, 'beforeSubmitPrompt'),
          expectedStdout: '{"continue":true}\n'
        },
        {
          label: 'cursor stop',
          command: getCursorPosixManagedCommand(scriptPath, 'stop'),
          expectedStdout: '{}\n'
        },
        {
          label: 'antigravity Stop',
          command: getAntigravityPosixManagedCommand(scriptPath, stopEvent),
          expectedStdout: '{"decision":""}\n'
        },
        {
          label: 'antigravity PreInvocation',
          command: getAntigravityPosixManagedCommand(scriptPath, preInvEvent),
          expectedStdout: '{}\n'
        }
      ]

      const outsideEnvs = [
        buildIsolatedEnv(tmpDir),
        buildIsolatedEnv(tmpDir, { ORCA_PANE_KEY: '', ORCA_AGENT_PANE: '' }),
        buildIsolatedEnv(tmpDir, {
          ORCA_AGENT_HOOK_PORT: '9999',
          ORCA_AGENT_HOOK_TOKEN: 'secret-token',
          ORCA_AGENT_HOOK_ENDPOINT: join(tmpDir, 'endpoint.sh')
        })
      ]

      for (const env of outsideEnvs) {
        for (const { label, command } of silentCases) {
          const res = await runShWithHeldOpenStdin(command, env)
          expect(res, label).toEqual({ code: 0, stdout: '', stderr: '' })
        }
        for (const { label, command, expectedStdout } of replyCases) {
          const res = runProcessSync({
            program: '/bin/sh',
            args: ['-c', command],
            env,
            input: '',
            timeoutMs: 5000
          })
          expect(res.code, label).toBe(0)
          expect(res.stdout, label).toBe(expectedStdout)
          expect(res.stderr, label).toBe('')
        }
      }
      expect(existsSync(markerPath)).toBe(false)

      // Scrub-safe alias admits the script inside Orca, and oversized stdin outside Orca still exits 0 cleanly.
      const admitted = runProcessSync({
        program: '/bin/sh',
        args: ['-c', wrapPosixHookCommand(scriptPath)],
        env: buildIsolatedEnv(tmpDir, { ORCA_AGENT_PANE: 'tab-1:leaf-1' }),
        timeoutMs: 5000
      })
      expect(admitted.code).toBe(9)
      expect(existsSync(markerPath)).toBe(true)

      const largeSilentRes = await new Promise<{
        code: number | null
        stdout: string
        stderr: string
      }>((resolve, reject) => {
        const child = spawn('/bin/sh', ['-c', wrapPosixHookCommand(scriptPath)], {
          env: buildIsolatedEnv(tmpDir),
          stdio: ['pipe', 'pipe', 'pipe']
        })
        let stdout = ''
        let stderr = ''
        child.stdin.on('error', () => {
          // Expected EPIPE because the silent outside-Orca guard exits before reading stdin.
        })
        child.stdout.on('data', (c: Buffer) => {
          stdout += c.toString('utf8')
        })
        child.stderr.on('data', (c: Buffer) => {
          stderr += c.toString('utf8')
        })
        child.on('error', reject)
        child.on('close', (code) => resolve({ code, stdout, stderr }))
        child.stdin.end('x'.repeat(1_000_000))
      })
      expect(largeSilentRes).toEqual({ code: 0, stdout: '', stderr: '' })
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
        env: buildIsolatedEnv(tmpDir, {
          ORCA_PANE_KEY: 'tab-1:leaf-1',
          ORCA_WRAP_TEST: 'expanded'
        }),
        timeoutMs: 5000
      })

      expect(result.code).toBe(7)
    }
  )
})

describe('wrapRuntimeHomeHookCommand', () => {
  const shell =
    process.platform === 'win32'
      ? join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe')
      : '/bin/sh'

  // Grok rejects unresolved bare variables even in untaken branches.

  it('executes the destination HOME script for the current runtime', () => {
    const sourceHome = join(tmpDir, 'source profile')
    const destinationHome = join(tmpDir, "destination $HOME ' & profile")
    const sourceScriptDir = join(sourceHome, '.orca', 'agent-hooks')
    const destinationScriptDir = join(destinationHome, '.orca', 'agent-hooks')
    mkdirSync(sourceScriptDir, { recursive: true })
    mkdirSync(destinationScriptDir, { recursive: true })
    const windowsExitCode = process.platform === 'win32' ? 7 : 9
    const posixExitCode = process.platform === 'win32' ? 9 : 7
    writeFileSync(
      join(destinationScriptDir, 'claude-hook.cmd'),
      `@echo off\r\nexit /b ${windowsExitCode}\r\n`,
      'utf-8'
    )
    writeFileSync(
      join(destinationScriptDir, 'claude-hook.sh'),
      `#!/bin/sh\nexit ${posixExitCode}\n`,
      'utf-8'
    )
    writeFileSync(join(sourceScriptDir, 'claude-hook.cmd'), '@echo off\r\nexit /b 9\r\n', 'utf-8')
    writeFileSync(join(sourceScriptDir, 'claude-hook.sh'), '#!/bin/sh\nexit 9\n', 'utf-8')
    chmodSync(join(destinationScriptDir, 'claude-hook.sh'), 0o755)

    const result = runProcessSync({
      program: shell,
      args: ['-c', wrapRuntimeHomeHookCommand('claude-hook')],
      env: buildIsolatedEnv(destinationHome, {
        ORCA_PANE_KEY: 'tab-1:leaf-1',
        HOME: destinationHome.replaceAll('\\', '/'),
        USERPROFILE: destinationHome
      }),
      timeoutMs: 5000
    })

    expect(result.timedOut).toBe(false)
    expect(result.code, result.stderr.toString()).toBe(7)
  })

  it.skipIf(process.platform === 'win32')(
    'emits neutral JSON and drains 1 MiB stdin without EPIPE when a lifecycle script is missing inside Orca',
    () => {
      const inPaneEnv = buildIsolatedEnv(tmpDir, {
        ORCA_PANE_KEY: 'tab-1:leaf-1',
        HOME: tmpDir.replaceAll('\\', '/')
      })
      for (const base of ['claude-hook', 'missing-orca-hook']) {
        const result = runShWithLargeStdin(
          wrapRuntimeHomeHookCommand(base, { neutralJsonWhenMissing: true }),
          inPaneEnv,
          join(tmpDir, `rt-${base}.status`)
        )
        expect(result, base).toEqual({
          code: 0,
          stdout: '{}\n',
          stderr: '',
          writerStatus: '0'
        })
      }
    }
  )

  it.skipIf(process.platform === 'win32')(
    'never launches .cmd or PowerShell under Git Bash (OSTYPE=msys) outside Orca even when launchers exist and HOME is unsafe, and exits before stdin on silent wrappers',
    async () => {
      const hookDir = join(tmpDir, '.orca', 'agent-hooks')
      const unsafeHome = join(tmpDir, 'home & unsafe')
      const unsafeHookDir = join(unsafeHome, '.orca', 'agent-hooks')
      const fakeSystemRoot = join(tmpDir, 'sysroot')
      const fakePowerShellDir = join(fakeSystemRoot, 'System32', 'WindowsPowerShell', 'v1.0')
      const markerPath = join(tmpDir, 'runtime-home-ran.marker')
      mkdirSync(hookDir, { recursive: true })
      mkdirSync(unsafeHookDir, { recursive: true })
      mkdirSync(fakePowerShellDir, { recursive: true })
      const sentinel = `#!/bin/sh\nprintf ran > ${JSON.stringify(markerPath)}\nprintf sentinel\nexit 9\n`
      writeFileSync(join(fakePowerShellDir, 'powershell.exe'), sentinel, { mode: 0o755 })
      for (const dir of [hookDir, unsafeHookDir]) {
        for (const base of ['claude-hook', 'claude-statusline']) {
          writeFileSync(join(dir, `${base}.sh`), sentinel, { mode: 0o755 })
          writeFileSync(join(dir, `${base}.cmd`), sentinel, { mode: 0o755 })
        }
      }

      const lifecycle = wrapRuntimeHomeHookCommand('claude-hook', { neutralJsonWhenMissing: true })
      const asyncPermission = `${POSIX_HOOK_ASYNC_FLAG}${lifecycle}`
      const statusLine = wrapRuntimeHomeHookCommand('claude-statusline')
      const postCompact = wrapRuntimeHomePosixHookCommand('claude-hook')

      // Silent runtime-HOME wrappers exit immediately before HOME/OSTYPE/stdin checks.
      const silentEnvCases: { env: Record<string, string>; shellPrefix: string }[] = [
        { env: buildIsolatedEnv(tmpDir), shellPrefix: '' },
        { env: buildIsolatedEnv(tmpDir), shellPrefix: 'unset HOME; ' },
        { env: buildIsolatedEnv(tmpDir, { OSTYPE: 'msys' }), shellPrefix: "HOME=''; " },
        { env: buildIsolatedEnv(tmpDir, { OSTYPE: 'msys' }), shellPrefix: '' },
        {
          env: buildIsolatedEnv(unsafeHome, { OSTYPE: 'msys', SYSTEMROOT: fakeSystemRoot }),
          shellPrefix: ''
        }
      ]
      for (const { env, shellPrefix } of silentEnvCases) {
        for (const cmd of [statusLine, postCompact]) {
          const res = await runShWithHeldOpenStdin(`${shellPrefix}${cmd}`, env)
          expect(res).toEqual({ code: 0, stdout: '', stderr: '' })
        }
      }

      // Reply-printing runtime-HOME wrappers keep executable .cmd and PowerShell launchers present under OSTYPE=msys and never dispatch them outside Orca.
      const msysEnvs = [
        { env: buildIsolatedEnv(tmpDir, { OSTYPE: 'msys' }), shellPrefix: '' },
        { env: buildIsolatedEnv(tmpDir, { OSTYPE: 'msys' }), shellPrefix: "HOME=''; " },
        {
          env: buildIsolatedEnv(unsafeHome, { OSTYPE: 'msys', SYSTEMROOT: fakeSystemRoot }),
          shellPrefix: ''
        }
      ]
      for (const { env, shellPrefix } of msysEnvs) {
        for (const cmd of [lifecycle, asyncPermission]) {
          const res = await runShWithHeldOpenStdin(`${shellPrefix}${cmd}`, env)
          expect(res).toEqual({ code: 0, stdout: '{}\n', stderr: '' })
        }
      }

      // POSIX reply-printing wrappers keep base drain behavior outside Orca and never launch the hook script.
      for (const cmd of [lifecycle, asyncPermission]) {
        const res = runProcessSync({
          program: '/bin/sh',
          args: ['-c', cmd],
          env: buildIsolatedEnv(tmpDir),
          input: '',
          timeoutMs: 5000
        })
        expect(res.code).toBe(0)
        expect(res.stdout).toBe('{}\n')
        expect(res.stderr).toBe('')
      }
      expect(existsSync(markerPath)).toBe(false)
    }
  )

  itFileLinks('enforces identical verified non-link isolated home variables', () => {
    const resolved = realpathSync(tmpDir)
    const env = buildIsolatedEnv(tmpDir)
    expect([env.HOME, env.USERPROFILE, env.CODEX_HOME, env.CLAUDE_CONFIG_DIR]).toEqual([
      resolved,
      resolved,
      resolved,
      resolved
    ])
    expect(() => buildIsolatedEnv(homedir())).toThrow('real home')
    expect(() => buildIsolatedEnv(tmpDir, { HOME: undefined })).toThrow('missing HOME')
    expect(() => buildIsolatedEnv(tmpDir, { HOME: '' })).toThrow('missing HOME')
    const otherDir = mkdtempSync(join(tmpdir(), 'orca-other-home-'))
    const linkedDir = join(tmpDir, 'linked-home')
    symlinkSync(otherDir, linkedDir)
    try {
      expect(() => buildIsolatedEnv(linkedDir)).toThrow('symlinked')
      expect(() => buildIsolatedEnv(tmpDir, { CODEX_HOME: otherDir })).toThrow('mismatched')
      expect(() => buildIsolatedEnv(tmpDir, { CLAUDE_CONFIG_DIR: linkedDir })).toThrow('symlinked')
    } finally {
      rmSync(otherDir, { recursive: true, force: true })
    }
  })
})
