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
import { wrapPosixHookCommand } from '../commands/posix-hook-command'
import { wrapWindowsHookCommand } from '../commands/windows-hook-command'
import { writeHooksJson } from '../configuration/hooks-json-write'
import type { HooksConfig } from '../configuration/hook-config-schema'
import '../scripts/hook-post-command'
import {
  wrapRuntimeHomeHookCommand,
  wrapRuntimeHomePosixHookCommand
} from '../commands/runtime-home-hook-command'
import { getPosixManagedCommand as getCursorPosix } from '../../../cursor/hook-script'
import { getPosixManagedCommand as getCopilotPosix } from '../../../copilot/copilot-managed-hook-definitions'
import { getAntigravityPosixManagedCommand as getAgyPosix } from '../../../antigravity/hook-command'
import { ANTIGRAVITY_EVENTS } from '../../../antigravity/hook-events'
import { getAntigravityTuiStatePosixCommand as getAgyTui } from '../../../antigravity/tui-state-settings'
import { quotePosixShell } from '../../../../shared/shell/launch/shell-argument-quoting'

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

const HOME_VARS = ['HOME', 'USERPROFILE', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR'] as const
const ORCA_VAR_RE = /^ORCA_(?:PANE_KEY|AGENT_PANE|AGENT_HOOK_(?:ENDPOINT|PORT|TOKEN))$/

function buildIsolatedEnv(home: string, overrides: Record<string, string | undefined> = {}) {
  const realHome = realpathSync(homedir())
  const isBad = (d: string | undefined) => !d || !existsSync(d) || lstatSync(d).isSymbolicLink()
  if (isBad(home) || !lstatSync(home).isDirectory() || realpathSync(home) === realHome) {
    throw new Error('Refusing real, missing, or symlinked home')
  }
  const resolved = realpathSync(home)
  const env: Record<string, string> = Object.fromEntries(
    Object.entries(process.env).filter(
      (e): e is [string, string] => e[1] !== undefined && !ORCA_VAR_RE.test(e[0])
    )
  )
  for (const k of HOME_VARS) {
    env[k] = resolved
  }
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) {
      delete env[k]
    } else {
      env[k] = v
    }
  }
  for (const k of HOME_VARS) {
    if (isBad(env[k]) || realpathSync(env[k]) !== resolved) {
      throw new Error(`Refusing invalid or mismatched ${k}`)
    }
  }
  return env
}

function runShHeldOpen(command: string, env: Record<string, string>) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn('/bin/sh', ['-c', command], { env, stdio: ['pipe', 'pipe', 'pipe'] })
    let [stdout, stderr] = ['', '']
    const timer = setTimeout(
      () => (child.kill('SIGKILL'), reject(new Error(`Timeout: ${command}`))),
      3000
    )
    child.stdout.on('data', (c: Buffer) => (stdout += c.toString('utf8')))
    child.stderr.on('data', (c: Buffer) => (stderr += c.toString('utf8')))
    child.on('error', (err) => (clearTimeout(timer), reject(err)))
    child.on(
      'close',
      (code) => (clearTimeout(timer), child.stdin.destroy(), resolve({ code, stdout, stderr }))
    )
  })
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
    'exits 0 before held-open stdin outside Orca on silent commands and keeps reply commands byte-identical to base',
    async () => {
      const hookDir = join(tmpDir, '.orca', 'agent-hooks')
      const marker = join(tmpDir, 'ran.marker')
      mkdirSync(hookDir, { recursive: true })
      const sentinel = `#!/bin/sh\nprintf ran > ${JSON.stringify(marker)}\nexit 9\n`
      const files =
        'hook.sh claude-hook.sh claude-hook.cmd claude-statusline.sh claude-statusline.cmd'
      for (const f of files.split(' ')) {
        writeFileSync(join(hookDir, f), sentinel, { mode: 0o755 })
      }
      const sp = join(hookDir, 'hook.sh')
      const ev = (name: string) => ANTIGRAVITY_EVENTS.find((e) => e.eventName === name)!
      const silent: [string, string][] = [
        ['silent POSIX', wrapPosixHookCommand(sp)],
        ['PostCompact', wrapRuntimeHomePosixHookCommand('claude-hook')],
        ['statusline', wrapRuntimeHomeHookCommand('claude-statusline')],
        ['agy PreToolUse', getAgyPosix(sp, ev('PreToolUse'))],
        ['agy TUI', getAgyTui(sp)]
      ]
      const envs: [string, Record<string, string>, string][] = [
        ['default', buildIsolatedEnv(tmpDir), ''],
        ['HOME unset', buildIsolatedEnv(tmpDir), 'unset HOME; '],
        ['msys .cmd', buildIsolatedEnv(tmpDir, { OSTYPE: 'msys' }), '']
      ]
      for (const [el, env, pfx] of envs) {
        for (const [l, cmd] of silent) {
          const res = await runShHeldOpen(`${pfx}${cmd}`, env)
          expect([res.code, res.stdout, res.stderr], `${l} (${el})`).toEqual([0, '', ''])
        }
      }
      expect(existsSync(marker)).toBe(false)

      // Frozen base (ffe5f7c74e4) outputs for reply-printing generators.
      const p = '/Users/dev/.orca/agent-hooks/hook.sh'
      const g = '[ -n "${ORCA_PANE_KEY-}${ORCA_AGENT_PANE-}" ]'
      const d = '{ command -p cat 2>/dev/null || cat; } >/dev/null 2>&1 || :'
      const bg =
        '{ exec 3<&0; { { command -p cat 2>/dev/null || cat; } <&3 || :; } >/dev/null 2>&1 & }'
      const execN = `trap '' PIPE; printf '{}\\n' 2>/dev/null || :; if { [ -p /dev/stdin ] || [ -S /dev/stdin ]; } && [ -f /bin/cat ] && [ -x /bin/cat ]; then exec /bin/cat >/dev/null 2>&1; fi; ${d}`
      const cap = 'ORCA_HOOK_AGENT_PID="${PPID:-}"; export ORCA_HOOK_AGENT_PID; '
      const psB64 =
        'JABQAHIAbwBnAHIAZQBzAHMAUAByAGUAZgBlAHIAZQBuAGMAZQA9ACcAUwBpAGwAZQBuAHQAbAB5AEMAbwBuAHQAaQBuAHUAZQAnADsAIABpAGYAIAAoAC0AbgBvAHQAIAAoACQAZQBuAHYAOgBPAFIAQwBBAF8AUABBAE4ARQBfAEsARQBZACAALQBvAHIAIAAkAGUAbgB2ADoATwBSAEMAQQBfAEEARwBFAE4AVABfAFAAQQBOAEUAKQApACAAewAgAFcAcgBpAHQAZQAtAE8AdQB0AHAAdQB0ACAAJwB7AH0AJwA7ACAAZQB4AGkAdAAgADAAIAB9ADsAIAB0AHIAeQAgAHsAIABTAGUAdAAtAEUAeABlAGMAdQB0AGkAbwBuAFAAbwBsAGkAYwB5ACAALQBTAGMAbwBwAGUAIABQAHIAbwBjAGUAcwBzACAALQBFAHgAZQBjAHUAdABpAG8AbgBQAG8AbABpAGMAeQAgAEIAeQBwAGEAcwBzACAALQBGAG8AcgBjAGUAIAAtAEUAcgByAG8AcgBBAGMAdABpAG8AbgAgAFMAaQBsAGUAbgB0AGwAeQBDAG8AbgB0AGkAbgB1AGUAIAB9ACAAYwBhAHQAYwBoACAAewB9ADsAIAAkAGgAbwBtAGUAUABhAHQAaAAgAD0AIAAkAGUAbgB2ADoASABPAE0ARQAgAC0AcgBlAHAAbABhAGMAZQAgACcAXgAvACgAWwBBAC0AWgBhAC0AegBdACkALwAnACwAIAAnACQAMQA6AC8AJwA7ACAAJABzAGMAcgBpAHAAdABQAGEAdABoACAAPQAgAEoAbwBpAG4ALQBQAGEAdABoACAAJABoAG8AbQBlAFAAYQB0AGgAIAAnAC4AbwByAGMAYQBcAGEAZwBlAG4AdAAtAGgAbwBvAGsAcwBcAGMAbABhAHUAZABlAC0AaABvAG8AawAuAGMAbQBkACcAOwAgAGkAZgAgACgAVABlAHMAdAAtAFAAYQB0AGgAIAAtAEwAaQB0AGUAcgBhAGwAUABhAHQAaAAgACQAcwBjAHIAaQBwAHQAUABhAHQAaAAgAC0AUABhAHQAaABUAHkAcABlACAATABlAGEAZgApACAAewAgACYAIAAkAHMAYwByAGkAcAB0AFAAYQB0AGgAOwAgAGUAeABpAHQAIAAkAEwAQQBTAFQARQBYAEkAVABDAE8ARABFACAAfQA7ACAAVwByAGkAdABlAC0ATwB1AHQAcAB1AHQAIAAnAHsAfQAnADsAIABpAGYAIAAoAC0AbgBvAHQAIAAkAGUAbgB2ADoATwBSAEMAQQBfAEEARwBFAE4AVABfAEgATwBPAEsAXwBQAE8AUgBUACAALQBvAHIAIAAtAG4AbwB0ACAAJABlAG4AdgA6AE8AUgBDAEEAXwBBAEcARQBOAFQAXwBIAE8ATwBLAF8AVABPAEsARQBOACAALQBvAHIAIAAtAG4AbwB0ACAAJABlAG4AdgA6AE8AUgBDAEEAXwBQAEEATgBFAF8ASwBFAFkAKQAgAHsAIABlAHgAaQB0ACAAMAAgAH0AOwAgAFsAQwBvAG4AcwBvAGwAZQBdADoAOgBJAG4ALgBSAGUAYQBkAFQAbwBFAG4AZAAoACkAIAB8ACAATwB1AHQALQBOAHUAbABsADsAIABlAHgAaQB0ACAAMAA='
      const wf = `printf '{}\\n'; if [ -z "\${ORCA_AGENT_HOOK_PORT-}" ] || [ -z "\${ORCA_AGENT_HOOK_TOKEN-}" ] || [ -z "\${ORCA_PANE_KEY-}" ]; then exit 0; fi; ${d}`
      const baseC = `if [ -z "\${HOME-}" ]; then case "\${OSTYPE-}" in msys*|cygwin*|win32*) ${wf} ;; *) ${execN} ;; esac; else case "\${OSTYPE-}" in msys*|cygwin*|win32*) if ${g} && [ -f "\${HOME-}/.orca/agent-hooks/claude-hook.cmd" ]; then case "\${HOME-}" in *\\&*|*\\^*|*\\(*|*\\)*|*\\;*|*,*|*=*|*%*|*\\!*) if [ -f "\${SYSTEMROOT-}/System32/WindowsPowerShell/v1.0/powershell.exe" ]; then "\${SYSTEMROOT-}/System32/WindowsPowerShell/v1.0/powershell.exe" -NoProfile -EncodedCommand ${psB64}; else ${wf}; fi ;; *) "\${HOME-}/.orca/agent-hooks/claude-hook.cmd" ;; esac; else ${wf}; fi ;; *) if ${g} && [ -f "\${HOME-}/.orca/agent-hooks/claude-hook.sh" ] && [ -r "\${HOME-}/.orca/agent-hooks/claude-hook.sh" ] && [ -x "\${HOME-}/.orca/agent-hooks/claude-hook.sh" ]; then ${cap}/bin/sh "\${HOME-}/.orca/agent-hooks/claude-hook.sh"; else ${execN}; fi ;; esac; fi`
      const bIf = (e: string, r: string, dr = d) =>
        `if ${g} && [ -f '${p}' ] && [ -r '${p}' ] && [ -x '${p}' ]; then ${e}/bin/sh '${p}'; else printf '%s\\n' '${r}'; ${dr}; fi`
      const shC = (n: string, r: string) =>
        `/bin/sh -c ${quotePosixShell(`${cap}${bIf(`ORCA_ANTIGRAVITY_EVENT='${n}' `, r, bg)}`)}`
      const rtC = wrapRuntimeHomeHookCommand('claude-hook', { neutralJsonWhenMissing: true })
      const cPr = getCursorPosix(p, 'beforeSubmitPrompt')
      const rCont = '{"continue":true}'
      const replies: [string, string, string][] = [
        ['claude', rtC, baseC],
        ['gemini', wrapPosixHookCommand(p, {}, { fallbackStdout: '{}' }), bIf('', '{}')],
        [
          'copilot',
          getCopilotPosix(p, 'SessionStart'),
          bIf("ORCA_COPILOT_HOOK_EVENT='SessionStart' ", '{}')
        ],
        ['cursor prompt', cPr, bIf(`ORCA_CURSOR_HOOK_RESPONSE='${rCont}' `, rCont)],
        ['cursor stop', getCursorPosix(p, 'stop'), bIf("ORCA_CURSOR_HOOK_RESPONSE='{}' ", '{}')],
        ['agy Stop', getAgyPosix(p, ev('Stop')), shC('Stop', '{"decision":""}')],
        ['agy PostToolUse', getAgyPosix(p, ev('PostToolUse')), shC('PostToolUse', '{}')]
      ]
      for (const [l, actual, expected] of replies) {
        expect(actual, l).toBe(expected)
      }
    }
  )

  it.skipIf(process.platform === 'win32')(
    'accepts a 1 MiB stdin write without broken pipe when the target script is missing inside a pane',
    () => {
      const stopEv = ANTIGRAVITY_EVENTS.find((e) => e.eventName === 'Stop')!
      const env = buildIsolatedEnv(tmpDir, { ORCA_PANE_KEY: 'tab-1:leaf-1' })
      const m = join(tmpDir, 'does-not-exist.sh')
      const rt = wrapRuntimeHomeHookCommand('missing-orca-hook', { neutralJsonWhenMissing: true })
      const cases: [string, string, string][] = [
        ['claude', rt, '{}\n'],
        ['gemini', wrapPosixHookCommand(m, {}, { fallbackStdout: '{}' }), '{}\n'],
        ['copilot', getCopilotPosix(m, 'SessionStart'), '{}\n'],
        ['cursor', getCursorPosix(m, 'beforeSubmitPrompt'), '{"continue":true}\n'],
        ['agy Stop', getAgyPosix(m, stopEv), '{"decision":""}\n']
      ]
      const pipe =
        '(dd if=/dev/zero bs=65536 count=16 2>/dev/null; printf "%s" "$?" > "$2") | /bin/sh -c "$1"'
      for (const [i, [l, cmd, out]] of cases.entries()) {
        const sf = join(tmpDir, `w-${i}.status`)
        const args = ['-c', pipe, '--', cmd, sf]
        const r = runProcessSync({ program: '/bin/sh', args, env, timeoutMs: 5000 })
        expect([r.code, r.stdout, r.stderr, readFileSync(sf, 'utf8')], l).toEqual([0, out, '', '0'])
      }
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

      const noPaneEnv = buildIsolatedEnv(tmpDir, { ORCA_WRAP_TEST: 'expanded' })
      const noPaneResult = runProcessSync({
        program: 'cmd.exe',
        args: ['/d', '/c', wrapWindowsHookCommand(scriptPath)],
        env: noPaneEnv,
        timeoutMs: 5000
      })

      expect(noPaneResult.code).toBe(0)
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

  itFileLinks(
    'resolves all four isolated home vars to one fresh dir and refuses real homes',
    () => {
      const resolved = realpathSync(tmpDir)
      expect(HOME_VARS.map((k) => buildIsolatedEnv(tmpDir)[k])).toEqual(Array(4).fill(resolved))
      expect(() => buildIsolatedEnv(homedir())).toThrow('real')
      expect(() => buildIsolatedEnv(tmpDir, { HOME: undefined })).toThrow('HOME')
      const other = join(tmpDir, 'other')
      const linked = join(tmpDir, 'linked')
      mkdirSync(other)
      symlinkSync(other, linked)
      expect(() => buildIsolatedEnv(linked)).toThrow('symlinked')
      expect(() => buildIsolatedEnv(tmpDir, { CODEX_HOME: other })).toThrow('CODEX_HOME')
    }
  )
})
