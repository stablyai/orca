import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { POSIX_HOOK_ASYNC_FLAG, wrapPosixHookCommand } from '../commands/posix-hook-command'
import {
  createManagedCommandMatcher,
  removeManagedCommands
} from '../commands/managed-hook-command-matching'
import { unquoteSinglePosixToken } from '../commands/posix-condition-clauses'
import {
  wrapRuntimeHomeHookCommand,
  wrapRuntimeHomePosixHookCommand
} from '../commands/runtime-home-hook-command'
import { HOOK_PARENT_CAPTURE } from '../scripts/hook-process-capture'
import {
  POSIX_HOOK_NEUTRAL_JSON_EXEC_DRAIN_COMMAND,
  POSIX_HOOK_STDIN_BACKGROUND_DRAIN_COMMAND,
  POSIX_HOOK_STDIN_DRAIN_COMMAND,
  WINDOWS_GIT_BASH_HOOK_ENVIRONMENT_GUARD,
  WINDOWS_POWERSHELL_HOOK_ENVIRONMENT_GUARD
} from '../scripts/hook-stdin-contract'
import type { HooksConfig } from '../configuration/hook-config-schema'
import {
  getPosixManagedCommand as getCursorPosixManagedCommand,
  isCursorManagedCommand
} from '../../../cursor/hook-script'
import { getPosixManagedCommand as getCopilotPosixManagedCommand } from '../../../copilot/copilot-managed-hook-definitions'
import { getAntigravityPosixManagedCommand } from '../../../antigravity/hook-command'
import { ANTIGRAVITY_EVENTS } from '../../../antigravity/hook-events'
import {
  buildInstalledConfig as buildAntigravityInstalledConfig,
  createAntigravityManagedCommandMatcher,
  getBundle as getAntigravityBundle
} from '../../../antigravity/hooks-json-bundle'
import { getAntigravityTuiStatePosixCommand } from '../../../antigravity/tui-state-settings'
import { quotePosixShell } from '../../../../shared/shell/launch/shell-argument-quoting'
import { quoteStartupArg } from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'

const ISOLATED_HOME_VARS = ['HOME', 'USERPROFILE', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR'] as const
const escapeRe = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Frozen v1.4.316 / origin/main POSIX + runtime-HOME ownership matcher logic.
const V316_PREFIXES = [
  new RegExp(`^${escapeRe(POSIX_HOOK_ASYNC_FLAG)}`),
  /^:\s+orca-agent-hook-form=\d+;\s*/,
  new RegExp(`^${escapeRe(HOOK_PARENT_CAPTURE)}`),
  /^\[ -n "\$\{ORCA_PANE_KEY-[^"\r\n]*" \]\s*\|\|\s*exit 0;\s*/
]
const V316_ENV_ASSIGN =
  /^[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'(?:\\''[^']*')*|"[^"\r\n`$]*"|[^\s;&|<>\r\n`"'$]+)[ \t]+/
const V316_ENV_GUARD =
  /^\[ -(?:n|z) "(?:\$\{(?:ORCA_PANE_KEY|ORCA_AGENT_PANE|ORCA_AGENT_HOOK_ROOT|ORCA_AGENT_HOOK_PORT|HOME)-\})+" \]$/

function isV316Path(raw: string, names: ReadonlySet<string>): boolean {
  const unquoted = unquoteSinglePosixToken(raw)
  const match = unquoted?.replaceAll('\\', '/').match(/(?:^|\/)agent-hooks\/([^/]+)$/)
  return match != null && names.has(match[1])
}

function isV316Fallback(fallback: string): boolean {
  let rest = fallback
    .trim()
    .replace(/^printf[ \t]+'%s\\n'[ \t]+'[^']*'(?:\\''[^']*')*;\s*/, '')
    .replace(/^printf[ \t]+'\{\}\\n';\s*/, '')
  if (rest.startsWith(WINDOWS_GIT_BASH_HOOK_ENVIRONMENT_GUARD)) {
    rest = rest.slice(WINDOWS_GIT_BASH_HOOK_ENVIRONMENT_GUARD.length).trimStart()
    if (rest.startsWith(';')) {
      rest = rest.slice(1).trimStart()
    }
  }
  if (rest.endsWith("; printf '{}\\n'")) {
    rest = rest.slice(0, -"; printf '{}\\n'".length).trimEnd()
  }
  return (
    rest === '' ||
    rest === ':' ||
    rest === 'exit 0' ||
    rest === POSIX_HOOK_STDIN_DRAIN_COMMAND ||
    rest === POSIX_HOOK_NEUTRAL_JSON_EXEC_DRAIN_COMMAND ||
    rest === POSIX_HOOK_STDIN_BACKGROUND_DRAIN_COMMAND
  )
}

function isV316EncodedPs(
  command: string,
  names: ReadonlySet<string>,
  options: { allowPaneGuard?: boolean } = {}
): boolean {
  const match = command.trim().match(/-EncodedCommand\s+([A-Za-z0-9+/=]+)$/i)
  if (!match) {
    return false
  }
  let decoded = Buffer.from(match[1], 'base64')
    .toString('utf16le')
    .trim()
    .replace(/^\$ProgressPreference\s*=\s*'SilentlyContinue';\s*/i, '')
  if (options.allowPaneGuard) {
    decoded = decoded.replace(
      /^if\s*\(\s*-not\s*\(\s*\$env:ORCA_PANE_KEY\s*-or\s*\$env:ORCA_AGENT_PANE\s*\)\s*\)\s*\{\s*(?:Write-Output\s+'(?:[^']|'')*';\s*)?exit\s+0\s*\};\s*/i,
      ''
    )
  }
  decoded = decoded.replace(
    /^(?:try\s*\{\s*Set-ExecutionPolicy\s+-Scope\s+Process\s+-ExecutionPolicy\s+Bypass\s+-Force\s+-ErrorAction\s+SilentlyContinue\s*\}\s*catch\s*\{\s*\};\s*|\$env:PSExecutionPolicyPreference\s*=\s*'Bypass';\s*)/i,
    ''
  )
  const homeMatch = decoded.match(
    /^\$homePath\s*=\s*\$env:HOME\s+-replace\s+'\^\/\(\[A-Za-z\]\)\/',\s*'\$1:\/';\s*\$scriptPath\s*=\s*Join-Path\s+\$homePath\s+'\.orca\\agent-hooks\\([^'\\]+)';\s*if\s*\(\s*Test-Path\s+-LiteralPath\s+\$scriptPath\s+-PathType\s+Leaf\s*\)\s*\{\s*&\s*\$scriptPath;\s*exit\s+\$LASTEXITCODE\s*\}(.*)$/i
  )
  if (!homeMatch || !names.has(homeMatch[1])) {
    return false
  }
  let tail = homeMatch[2].trim().replace(/^;\s*/, '')
  tail = tail.replace(/^Write-Output\s+'(?:[^']|'')*';\s*/i, '')
  if (tail.startsWith(WINDOWS_POWERSHELL_HOOK_ENVIRONMENT_GUARD)) {
    tail = tail
      .slice(WINDOWS_POWERSHELL_HOOK_ENVIRONMENT_GUARD.length)
      .trimStart()
      .replace(/^;\s*/, '')
  }
  return (
    tail
      .replace(/^\[Console\]::In\.ReadToEnd\(\)\s*\|\s*Out-Null(?:;\s*)?/i, '')
      .replace(/^exit\s+0$/i, '')
      .trim() === ''
  )
}

function isV316If(command: string, names: ReadonlySet<string>): boolean {
  const trimmed = command.trim()
  if (!trimmed.startsWith('if ') || !trimmed.endsWith('; fi')) {
    return false
  }
  const inner = trimmed.slice('if '.length, -'; fi'.length)
  const thenIdx = inner.indexOf('; then ')
  if (thenIdx === -1) {
    return false
  }
  const cond = inner.slice(0, thenIdx)
  const afterThen = inner.slice(thenIdx + '; then '.length)
  const elseIdx = afterThen.indexOf('; else ')
  const body = elseIdx === -1 ? afterThen : afterThen.slice(0, elseIdx)
  const fallback = elseIdx === -1 ? null : afterThen.slice(elseIdx + '; else '.length)
  const condOk = cond
    .split(/[ \t]+&&[ \t]+/)
    .every(
      (clause) =>
        V316_ENV_GUARD.test(clause) ||
        (/^\[ -[frx] /.test(clause) &&
          isV316Path(clause.slice('[ -f '.length, -' ]'.length), names))
    )
  let bodyRest = body.trim()
  if (bodyRest.startsWith(HOOK_PARENT_CAPTURE)) {
    bodyRest = bodyRest.slice(HOOK_PARENT_CAPTURE.length).trimStart()
  }
  while (V316_ENV_ASSIGN.test(bodyRest)) {
    bodyRest = bodyRest.replace(V316_ENV_ASSIGN, '')
  }
  const bodyOk = isV316Path(bodyRest.replace(/^(?:\/bin\/sh|sh|bash)[ \t]+/, ''), names)
  return condOk && bodyOk && (fallback === null || isV316Fallback(fallback))
}

function matchesOldPosixOrRuntimeHome(
  command: string,
  scriptFileName: string,
  options: { allowBaseWindowsPaneGate?: boolean } = {}
): boolean {
  const stem = scriptFileName.replace(/\.(?:cmd|ps1|sh)$/, '')
  const names = new Set([scriptFileName, `${stem}.cmd`, `${stem}.ps1`, `${stem}.sh`])
  let rest = command.trim()
  if (rest.startsWith('/bin/sh -c ')) {
    const unwrapped = unquoteSinglePosixToken(rest.slice('/bin/sh -c '.length))
    if (!unwrapped) {
      return false
    }
    rest = unwrapped.trim()
  }
  for (const prefix of V316_PREFIXES) {
    rest = rest.replace(prefix, '')
  }
  const rt = rest.match(
    /^if\s+\[\s+-z\s+"\$\{HOME-\}"\s+\];\s+then\s+([\s\S]+?);\s+else\s+case\s+"\$\{OSTYPE-\}"\s+in\s+msys\*\|cygwin\*\|win32\*\)\s+([\s\S]+?)\s+;;\s+\*\)\s+(if\s+[\s\S]+?)\s+;;\s+esac;\s+fi$/
  )
  if (rt) {
    const hf = rt[1].match(
      /^case\s+"\$\{OSTYPE-\}"\s+in\s+msys\*\|cygwin\*\|win32\*\)\s+([\s\S]+?)\s+;;\s+\*\)\s+([\s\S]+?)\s+;;\s+esac$/
    )
    const winBranchRe = options.allowBaseWindowsPaneGate
      ? /^if\s+(?:\[\s+-n\s+"\$\{ORCA_PANE_KEY-\}\$\{ORCA_AGENT_PANE-\}"\s+\]\s+&&\s+)?\[\s+-f\s+("\$\{HOME-\}\/\.orca\/agent-hooks\/[^"]+")\s+\];\s+then\s+case\s+"\$\{HOME-\}"\s+in\s+[\s\S]+?\)\s+if\s+\[\s+-f\s+"\$\{SYSTEMROOT-\}\/System32\/WindowsPowerShell\/v1\.0\/powershell\.exe"\s+\];\s+then\s+([\s\S]+?);\s+else\s+([\s\S]+?);\s+fi\s+;;\s+\*\)\s+("\$\{HOME-\}\/\.orca\/agent-hooks\/[^"]+")\s+;;\s+esac;\s+else\s+([\s\S]+?);\s+fi$/
      : /^if\s+\[\s+-f\s+("\$\{HOME-\}\/\.orca\/agent-hooks\/[^"]+")\s+\];\s+then\s+case\s+"\$\{HOME-\}"\s+in\s+[\s\S]+?\)\s+if\s+\[\s+-f\s+"\$\{SYSTEMROOT-\}\/System32\/WindowsPowerShell\/v1\.0\/powershell\.exe"\s+\];\s+then\s+([\s\S]+?);\s+else\s+([\s\S]+?);\s+fi\s+;;\s+\*\)\s+("\$\{HOME-\}\/\.orca\/agent-hooks\/[^"]+")\s+;;\s+esac;\s+else\s+([\s\S]+?);\s+fi$/
    const wb = rt[2].match(winBranchRe)
    return (
      hf != null &&
      isV316Fallback(hf[1]) &&
      isV316Fallback(hf[2]) &&
      wb != null &&
      isV316Path(wb[1], names) &&
      isV316EncodedPs(wb[2], names, { allowPaneGuard: options.allowBaseWindowsPaneGate }) &&
      isV316Fallback(wb[3]) &&
      isV316Path(wb[4], names) &&
      isV316Fallback(wb[5]) &&
      isV316If(rt[3], names)
    )
  }
  return isV316If(rest, names)
}

function buildIsolatedEnv(privateHome: string): Record<string, string> {
  const realHome = realpathSync(homedir())
  if (!privateHome || !existsSync(privateHome) || lstatSync(privateHome).isSymbolicLink()) {
    throw new Error('Refusing to run hook test without a non-symlink isolated home directory')
  }
  const resolved = realpathSync(privateHome)
  if (resolved === realHome) {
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
    env[key] = resolved
  }
  return env
}

function runShWithHeldOpenStdin(
  command: string,
  env: Record<string, string>
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn('/bin/sh', ['-c', command], { env, stdio: ['pipe', 'pipe', 'pipe'] })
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

let tmpDir: string

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'orca-downgrade-compat-'))
})

afterEach(() => {
  if (tmpDir && existsSync(tmpDir) && realpathSync(tmpDir) !== realpathSync(homedir())) {
    rmSync(tmpDir, { recursive: true, force: true })
  }
})

describe('POSIX and runtime-HOME downgrade compatibility with v1.4.316/main', () => {
  it.skipIf(process.platform === 'win32')(
    'matches old/new shapes both ways, keeps handler count 1 across new->old->new, and exits before stdin outside Orca',
    async () => {
      const hookDir = join(tmpDir, '.orca', 'agent-hooks')
      const markerPath = join(tmpDir, 'ran.marker')
      mkdirSync(hookDir, { recursive: true })
      const makeScript = (file: string): string => {
        const scriptPath = join(hookDir, file)
        writeFileSync(
          scriptPath,
          `#!/bin/sh\nprintf ran > ${JSON.stringify(markerPath)}\nexit 9\n`,
          { mode: 0o755 }
        )
        return scriptPath
      }
      const v316Guard = '[ -n "${ORCA_PANE_KEY-}${ORCA_AGENT_PANE-}" ]'
      const v316Posix = (p: string, env = '', reply?: string, bg = false): string => {
        const q = quotePosixShell(p)
        const drain = bg
          ? POSIX_HOOK_STDIN_BACKGROUND_DRAIN_COMMAND
          : POSIX_HOOK_STDIN_DRAIN_COMMAND
        const fb =
          reply === undefined ? drain : `printf '%s\\n' ${quotePosixShell(reply)}; ${drain}`
        return `if ${v316Guard} && [ -f ${q} ] && [ -r ${q} ] && [ -x ${q} ]; then ${env}/bin/sh ${q}; else ${fb}; fi`
      }
      const encodeV316Ps = (base: string, neutral: boolean): string =>
        Buffer.from(
          `$ProgressPreference='SilentlyContinue'; try { Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force -ErrorAction SilentlyContinue } catch {}; $homePath = $env:HOME -replace '^/([A-Za-z])/', '$1:/'; $scriptPath = Join-Path $homePath '.orca\\agent-hooks\\${base}.cmd'; if (Test-Path -LiteralPath $scriptPath -PathType Leaf) { & $scriptPath; exit $LASTEXITCODE }${neutral ? "; Write-Output '{}'" : ''}; ${WINDOWS_POWERSHELL_HOOK_ENVIRONMENT_GUARD}; [Console]::In.ReadToEnd() | Out-Null; exit 0`,
          'utf16le'
        ).toString('base64')
      const v316RuntimeHome = (base: string, neutral: boolean): string => {
        const winFb = `${neutral ? "printf '{}\\n'; " : ''}${WINDOWS_GIT_BASH_HOOK_ENVIRONMENT_GUARD}; ${POSIX_HOOK_STDIN_DRAIN_COMMAND}`
        const posixFb = neutral
          ? POSIX_HOOK_NEUTRAL_JSON_EXEC_DRAIN_COMMAND
          : POSIX_HOOK_STDIN_DRAIN_COMMAND
        const parent = base === 'claude-hook' ? HOOK_PARENT_CAPTURE : ''
        return `if [ -z "\${HOME-}" ]; then case "\${OSTYPE-}" in msys*|cygwin*|win32*) ${winFb} ;; *) ${posixFb} ;; esac; else case "\${OSTYPE-}" in msys*|cygwin*|win32*) if [ -f "\${HOME-}/.orca/agent-hooks/${base}.cmd" ]; then case "\${HOME-}" in *\\&*|*\\^*|*\\(*|*\\)*|*\\;*|*,*|*=*|*%*|*\\!*) if [ -f "\${SYSTEMROOT-}/System32/WindowsPowerShell/v1.0/powershell.exe" ]; then "\${SYSTEMROOT-}/System32/WindowsPowerShell/v1.0/powershell.exe" -NoProfile -EncodedCommand ${encodeV316Ps(base, neutral)}; else ${winFb}; fi ;; *) "\${HOME-}/.orca/agent-hooks/${base}.cmd" ;; esac; else ${winFb}; fi ;; *) if ${v316Guard} && [ -f "\${HOME-}/.orca/agent-hooks/${base}.sh" ] && [ -r "\${HOME-}/.orca/agent-hooks/${base}.sh" ] && [ -x "\${HOME-}/.orca/agent-hooks/${base}.sh" ]; then ${parent}/bin/sh "\${HOME-}/.orca/agent-hooks/${base}.sh"; else ${posixFb}; fi ;; esac; fi`
      }

      makeScript('claude-hook.sh')
      makeScript('claude-hook.cmd')
      makeScript('claude-statusline.sh')
      makeScript('claude-statusline.cmd')
      const grokSh = makeScript('grok-hook.sh')
      const geminiSh = makeScript('gemini-hook.sh')
      const copilotSh = makeScript('copilot-hook.sh')
      const cursorSh = makeScript('cursor-hook.sh')
      const agySh = makeScript('antigravity-hook.sh')
      const agyTuiSh = makeScript('antigravity-tui-state.sh')
      const stopEvent = ANTIGRAVITY_EVENTS.find((e) => e.eventName === 'Stop')!
      const preToolEvent = ANTIGRAVITY_EVENTS.find((e) => e.eventName === 'PreToolUse')!
      const postToolEvent = ANTIGRAVITY_EVENTS.find((e) => e.eventName === 'PostToolUse')!
      const oldClaude = v316RuntimeHome('claude-hook', true)

      const rows = [
        {
          label: 'claude lifecycle',
          scriptFile: 'claude-hook.sh',
          oldCmd: oldClaude,
          newCmd: wrapRuntimeHomeHookCommand('claude-hook', { neutralJsonWhenMissing: true }),
          reply: '{}\n',
          matcher: createManagedCommandMatcher('claude-hook.sh'),
          // Base branch #73558 Windows pane gate requires the #73558 reader release (45cacf2fdd1).
          allowBaseWindowsPaneGate: true,
          heldOpenOutside: false,
          heldOpenMsysOutside: true
        },
        {
          label: 'claude async PermissionRequest',
          scriptFile: 'claude-hook.sh',
          oldCmd: `${POSIX_HOOK_ASYNC_FLAG}${oldClaude}`,
          newCmd: `${POSIX_HOOK_ASYNC_FLAG}${wrapRuntimeHomeHookCommand('claude-hook', { neutralJsonWhenMissing: true })}`,
          reply: '{}\n',
          matcher: createManagedCommandMatcher('claude-hook.sh'),
          allowBaseWindowsPaneGate: true,
          heldOpenOutside: false,
          heldOpenMsysOutside: true
        },
        {
          label: 'claude PostCompact',
          scriptFile: 'claude-hook.sh',
          oldCmd: `if [ -n "\${HOME-}" ] && [ -f "\${HOME-}/.orca/agent-hooks/claude-hook.sh" ] && [ -r "\${HOME-}/.orca/agent-hooks/claude-hook.sh" ] && [ -x "\${HOME-}/.orca/agent-hooks/claude-hook.sh" ]; then ${HOOK_PARENT_CAPTURE}/bin/sh "\${HOME-}/.orca/agent-hooks/claude-hook.sh"; else ${POSIX_HOOK_STDIN_DRAIN_COMMAND}; fi`,
          newCmd: wrapRuntimeHomePosixHookCommand('claude-hook'),
          reply: '',
          matcher: createManagedCommandMatcher('claude-hook.sh'),
          allowBaseWindowsPaneGate: false,
          heldOpenOutside: true,
          heldOpenMsysOutside: true
        },
        {
          label: 'claude statusline',
          scriptFile: 'claude-statusline.sh',
          oldCmd: v316RuntimeHome('claude-statusline', false),
          newCmd: wrapRuntimeHomeHookCommand('claude-statusline'),
          reply: '',
          matcher: createManagedCommandMatcher('claude-statusline.sh'),
          allowBaseWindowsPaneGate: false,
          heldOpenOutside: true,
          heldOpenMsysOutside: true
        },
        {
          label: 'silent POSIX (grok/droid/kiro/etc.)',
          scriptFile: 'grok-hook.sh',
          oldCmd: v316Posix(grokSh),
          newCmd: wrapPosixHookCommand(grokSh),
          reply: '',
          matcher: createManagedCommandMatcher('grok-hook.sh'),
          allowBaseWindowsPaneGate: false,
          heldOpenOutside: true,
          heldOpenMsysOutside: false
        },
        {
          label: 'gemini POSIX',
          scriptFile: 'gemini-hook.sh',
          oldCmd: v316Posix(geminiSh, '', '{}'),
          newCmd: wrapPosixHookCommand(geminiSh, {}, { fallbackStdout: '{}' }),
          reply: '{}\n',
          matcher: createManagedCommandMatcher('gemini-hook.sh'),
          allowBaseWindowsPaneGate: false,
          heldOpenOutside: false,
          heldOpenMsysOutside: false
        },
        {
          label: 'copilot POSIX',
          scriptFile: 'copilot-hook.sh',
          oldCmd: v316Posix(copilotSh, "ORCA_COPILOT_HOOK_EVENT='PreToolUse' ", '{}'),
          newCmd: getCopilotPosixManagedCommand(copilotSh, 'PreToolUse'),
          reply: '{}\n',
          matcher: createManagedCommandMatcher('copilot-hook.sh'),
          allowBaseWindowsPaneGate: false,
          heldOpenOutside: false,
          heldOpenMsysOutside: false
        },
        {
          label: 'cursor beforeSubmitPrompt POSIX',
          scriptFile: 'cursor-hook.sh',
          oldCmd: `/bin/sh -c ${quoteStartupArg(v316Posix(cursorSh, `ORCA_CURSOR_HOOK_RESPONSE='{"continue":true}' `, '{"continue":true}'), 'posix')}`,
          newCmd: `/bin/sh -c ${quoteStartupArg(getCursorPosixManagedCommand(cursorSh, 'beforeSubmitPrompt'), 'posix')}`,
          reply: '{"continue":true}\n',
          matcher: isCursorManagedCommand,
          allowBaseWindowsPaneGate: false,
          heldOpenOutside: false,
          heldOpenMsysOutside: false
        },
        {
          label: 'cursor stop POSIX',
          scriptFile: 'cursor-hook.sh',
          oldCmd: `/bin/sh -c ${quoteStartupArg(v316Posix(cursorSh, `ORCA_CURSOR_HOOK_RESPONSE='{}' `, '{}'), 'posix')}`,
          newCmd: `/bin/sh -c ${quoteStartupArg(getCursorPosixManagedCommand(cursorSh, 'stop'), 'posix')}`,
          reply: '{}\n',
          matcher: isCursorManagedCommand,
          allowBaseWindowsPaneGate: false,
          heldOpenOutside: false,
          heldOpenMsysOutside: false
        },
        {
          label: 'antigravity PreToolUse POSIX',
          scriptFile: 'antigravity-hook.sh',
          oldCmd: `/bin/sh -c ${quotePosixShell(`${HOOK_PARENT_CAPTURE}${v316Posix(agySh, "ORCA_ANTIGRAVITY_EVENT='PreToolUse' ", undefined, true)}`)}`,
          newCmd: getAntigravityPosixManagedCommand(agySh, preToolEvent),
          reply: '',
          matcher: createAntigravityManagedCommandMatcher(),
          allowBaseWindowsPaneGate: false,
          heldOpenOutside: true,
          heldOpenMsysOutside: false
        },
        {
          label: 'antigravity Stop POSIX',
          scriptFile: 'antigravity-hook.sh',
          oldCmd: `/bin/sh -c ${quotePosixShell(`${HOOK_PARENT_CAPTURE}${v316Posix(agySh, "ORCA_ANTIGRAVITY_EVENT='Stop' ", '{"decision":""}', true)}`)}`,
          newCmd: getAntigravityPosixManagedCommand(agySh, stopEvent),
          reply: '{"decision":""}\n',
          matcher: createAntigravityManagedCommandMatcher(),
          allowBaseWindowsPaneGate: false,
          heldOpenOutside: false,
          heldOpenMsysOutside: false
        },
        {
          label: 'antigravity PostToolUse POSIX',
          scriptFile: 'antigravity-hook.sh',
          oldCmd: `/bin/sh -c ${quotePosixShell(`${HOOK_PARENT_CAPTURE}${v316Posix(agySh, "ORCA_ANTIGRAVITY_EVENT='PostToolUse' ", '{}', true)}`)}`,
          newCmd: getAntigravityPosixManagedCommand(agySh, postToolEvent),
          reply: '{}\n',
          matcher: createAntigravityManagedCommandMatcher(),
          allowBaseWindowsPaneGate: false,
          heldOpenOutside: false,
          heldOpenMsysOutside: false
        },
        {
          label: 'antigravity TUI state POSIX',
          scriptFile: 'antigravity-tui-state.sh',
          oldCmd: `/bin/sh -c ${quotePosixShell(`${HOOK_PARENT_CAPTURE}${v316Guard} || exit 0; if [ -f ${quotePosixShell(agyTuiSh)} ] && [ -r ${quotePosixShell(agyTuiSh)} ] && [ -x ${quotePosixShell(agyTuiSh)} ]; then /bin/sh ${quotePosixShell(agyTuiSh)}; else ${POSIX_HOOK_STDIN_BACKGROUND_DRAIN_COMMAND}; fi`)}`,
          newCmd: getAntigravityTuiStatePosixCommand(agyTuiSh),
          reply: '',
          matcher: createManagedCommandMatcher('antigravity-tui-state.sh'),
          allowBaseWindowsPaneGate: false,
          heldOpenOutside: true,
          heldOpenMsysOutside: false
        }
      ]

      const outsideEnv = buildIsolatedEnv(tmpDir)
      const outsideMsysEnv = { ...outsideEnv, OSTYPE: 'msys' }
      const userHook = { type: 'command' as const, command: 'echo user-hook' }
      for (const row of rows) {
        expect(row.matcher(row.oldCmd), `${row.label}: current matches frozen old`).toBe(true)
        expect(row.matcher(row.newCmd), `${row.label}: current matches new`).toBe(true)
        const oldMatchesNew = (c: string | undefined) =>
          typeof c === 'string' &&
          matchesOldPosixOrRuntimeHome(c, row.scriptFile, {
            allowBaseWindowsPaneGate: row.allowBaseWindowsPaneGate
          })
        expect(oldMatchesNew(row.newCmd), `${row.label}: old reader matches new`).toBe(true)

        const installedNew = [
          { hooks: [userHook, { type: 'command' as const, command: row.newCmd }] }
        ]
        const downgraded = [
          ...removeManagedCommands(installedNew, oldMatchesNew),
          { hooks: [{ type: 'command' as const, command: row.oldCmd }] }
        ]
        expect(
          downgraded.flatMap((d) => d.hooks ?? []).map((h) => h.command),
          `${row.label}: new->old`
        ).toEqual([userHook.command, row.oldCmd])
        const reUpgraded = [
          ...removeManagedCommands(downgraded, row.matcher),
          { hooks: [{ type: 'command' as const, command: row.newCmd }] }
        ]
        expect(
          reUpgraded.flatMap((d) => d.hooks ?? []).map((h) => h.command),
          `${row.label}: new->old->new`
        ).toEqual([userHook.command, row.newCmd])

        if (row.heldOpenOutside) {
          const res = await runShWithHeldOpenStdin(row.newCmd, outsideEnv)
          expect(res, `${row.label}: outside Orca (held-open stdin)`).toEqual({
            code: 0,
            stdout: row.reply,
            stderr: ''
          })
        }
        if (row.heldOpenMsysOutside) {
          const res = await runShWithHeldOpenStdin(row.newCmd, outsideMsysEnv)
          expect(res, `${row.label}: outside Orca msys with .cmd present`).toEqual({
            code: 0,
            stdout: row.reply,
            stderr: ''
          })
        }
      }

      const agyConfig: HooksConfig = {
        'orca-status': {
          Stop: [
            userHook,
            { type: 'command', command: getAntigravityPosixManagedCommand(agySh, stopEvent) }
          ]
        }
      }
      buildAntigravityInstalledConfig(
        agyConfig,
        (event) => getAntigravityPosixManagedCommand(agySh, event),
        createAntigravityManagedCommandMatcher()
      )
      const stopEntries = getAntigravityBundle(agyConfig).Stop
      expect(Array.isArray(stopEntries) ? stopEntries : []).toHaveLength(2)
      expect(existsSync(markerPath)).toBe(false)
    }
  )
})
