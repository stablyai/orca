import { HOOK_PARENT_CAPTURE } from '../scripts/hook-process-capture'
import {
  POSIX_HOOK_NEUTRAL_JSON_EXEC_DRAIN_COMMAND,
  POSIX_HOOK_STDIN_DRAIN_COMMAND,
  WINDOWS_GIT_BASH_HOOK_ENVIRONMENT_GUARD,
  WINDOWS_POWERSHELL_HOOK_ENVIRONMENT_GUARD
} from '../scripts/hook-stdin-contract'
import {
  encodeWindowsPowerShellHookCommand,
  WINDOWS_POWERSHELL_HOOK_SWITCHES
} from './windows-powershell-hook-launcher'
import { POSIX_ORCA_PANE_GUARD } from './posix-hook-command'

const MANAGED_SCRIPT_BASE_NAME = /^[A-Za-z0-9_-]+$/
const WINDOWS_GIT_BASH_RUNTIME_HOME_UNSAFE = '*\\&*|*\\^*|*\\(*|*\\)*|*\\;*|*,*|*=*|*%*|*\\!*'

function assertManagedScriptBaseName(scriptBaseName: string): void {
  if (!MANAGED_SCRIPT_BASE_NAME.test(scriptBaseName)) {
    throw new Error(`Invalid managed script base name: ${scriptBaseName}`)
  }
}

function buildPosixBranch(
  scriptBaseName: string,
  missingScriptFallback: string,
  options: { requireHome?: boolean; requirePane?: boolean } = {}
): string {
  const posixScript = `"\${HOME-}/.orca/agent-hooks/${scriptBaseName}.sh"`
  const homeGuard = options.requireHome ? '[ -n "${HOME-}" ] && ' : ''
  const paneGuard = options.requirePane ? `${POSIX_ORCA_PANE_GUARD} && ` : ''
  const parentCapture =
    scriptBaseName === 'claude-hook' || scriptBaseName === 'openclaude-hook'
      ? HOOK_PARENT_CAPTURE
      : ''
  return `if ${paneGuard}${homeGuard}[ -f ${posixScript} ] && [ -r ${posixScript} ] && [ -x ${posixScript} ]; then ${parentCapture}/bin/sh ${posixScript}; else ${missingScriptFallback}; fi`
}

// Claude echoes this command after /compact and the event is rare, so it stays short and unguarded.
export function wrapRuntimeHomePosixHookCommand(scriptBaseName: string): string {
  assertManagedScriptBaseName(scriptBaseName)
  return buildPosixBranch(scriptBaseName, POSIX_HOOK_STDIN_DRAIN_COMMAND, { requireHome: true })
}

export function usesPosixExecHookDrain(scriptBaseName: string): boolean {
  return scriptBaseName === 'claude-hook' || scriptBaseName === 'openclaude-hook'
}

export function wrapRuntimeHomeHookCommand(
  scriptBaseName: string,
  options: {
    neutralJsonWhenMissing?: boolean
    posixExecDrain?: boolean
    stdinMayStayOpen?: boolean
    includeWindowsPaneGuard?: boolean
  } = {}
): string {
  assertManagedScriptBaseName(scriptBaseName)
  // Grok rejects unresolved bare variables even in untaken platform branches.
  const windowsScript = `"\${HOME-}/.orca/agent-hooks/${scriptBaseName}.cmd"`
  const drain = POSIX_HOOK_STDIN_DRAIN_COMMAND
  const neutralJson = options.neutralJsonWhenMissing ? `printf '{}\\n'` : ''
  const useExecDrain =
    options.posixExecDrain ?? (Boolean(neutralJson) && usesPosixExecHookDrain(scriptBaseName))
  // Answer before tail-exec draining on POSIX so /bin/cat replaces /bin/sh instead of forking; Windows guards before reading abandoned stdin.
  const posixMissingScriptFallback =
    neutralJson && useExecDrain
      ? POSIX_HOOK_NEUTRAL_JSON_EXEC_DRAIN_COMMAND
      : neutralJson
        ? `${drain}; ${neutralJson}`
        : drain
  const windowsMissingScriptFallback = options.stdinMayStayOpen
    ? neutralJson || ':'
    : [...(neutralJson ? [neutralJson] : []), WINDOWS_GIT_BASH_HOOK_ENVIRONMENT_GUARD, drain].join(
        '; '
      )
  // Stdin ownership follows the caller platform even when HOME is missing.
  const missingScriptFallback = `case "\${OSTYPE-}" in msys*|cygwin*|win32*) ${windowsMissingScriptFallback} ;; *) ${posixMissingScriptFallback} ;; esac`
  const powershell = '"${SYSTEMROOT-}/System32/WindowsPowerShell/v1.0/powershell.exe"'
  const powershellFallback = options.neutralJsonWhenMissing ? "; Write-Output '{}'" : ''
  const powershellDrain = options.stdinMayStayOpen
    ? ''
    : `; ${WINDOWS_POWERSHELL_HOOK_ENVIRONMENT_GUARD}; [Console]::In.ReadToEnd() | Out-Null`
  const powershellCommand = `$homePath = $env:HOME -replace '^/([A-Za-z])/', '$1:/'; $scriptPath = Join-Path $homePath '.orca\\agent-hooks\\${scriptBaseName}.cmd'; if (Test-Path -LiteralPath $scriptPath -PathType Leaf) { & $scriptPath; exit $LASTEXITCODE }${powershellFallback}${powershellDrain}; exit 0`
  const includeWindowsPaneGuard = options.includeWindowsPaneGuard !== false
  const encodedCommand = encodeWindowsPowerShellHookCommand(
    powershellCommand,
    includeWindowsPaneGuard
      ? { paneGuardFallback: options.neutralJsonWhenMissing ? '{}' : null }
      : {}
  )
  // Match native launcher switches to preserve AV compatibility across both entry paths.
  const powershellInvocation = `${powershell} ${WINDOWS_POWERSHELL_HOOK_SWITCHES} -EncodedCommand ${encodedCommand}`
  const encodedWindowsBranch = `if [ -f ${powershell} ]; then ${powershellInvocation}; else ${windowsMissingScriptFallback}; fi`
  const windowsPanePrefix = includeWindowsPaneGuard ? `${POSIX_ORCA_PANE_GUARD} && ` : ''
  const windowsBranch = `if ${windowsPanePrefix}[ -f ${windowsScript} ]; then case "\${HOME-}" in ${WINDOWS_GIT_BASH_RUNTIME_HOME_UNSAFE}) ${encodedWindowsBranch} ;; *) ${windowsScript} ;; esac; else ${windowsMissingScriptFallback}; fi`
  const posixBranch = buildPosixBranch(scriptBaseName, posixMissingScriptFallback, {
    requirePane: true
  })
  // Shell-owned OSTYPE avoids spawning a process for each platform check.
  return `if [ -z "\${HOME-}" ]; then ${missingScriptFallback}; else case "\${OSTYPE-}" in msys*|cygwin*|win32*) ${windowsBranch} ;; *) ${posixBranch} ;; esac; fi`
}

const RUNTIME_HOME_PREFIX = 'if [ -z "${HOME-}" ]; then '
const RUNTIME_HOME_OSTYPE_SWITCH = '; else case "${OSTYPE-}" in msys*|cygwin*|win32*) '
const RUNTIME_HOME_POSIX_SWITCH = ' ;; *) '
const RUNTIME_HOME_SUFFIX = ' ;; esac; fi'
const WINDOWS_BRANCH_PANE_GUARD = '[ -n "${ORCA_PANE_KEY-}${ORCA_AGENT_PANE-}" ] && '
const WINDOWS_BRANCH_MARKERS = [
  ' ]; then case "${HOME-}" in ',
  ') if [ -f "${SYSTEMROOT-}/System32/WindowsPowerShell/v1.0/powershell.exe" ]; then ',
  '; else ',
  '; fi ;; *) ',
  ' ;; esac; else '
] as const

export type ParsedRuntimeHomeCommand = {
  missingFallback: string
  windowsScript: string
  windowsPsInvocation: string
  windowsPsFallback: string
  windowsFinalFallback: string
  posixBranch: string
}

/** Monotonic O(N) parser for Orca's runtime-home shell wrapper; avoids backtracking on malformed input. */
export function parseOrcaRuntimeHomeCommand(command: string): ParsedRuntimeHomeCommand | null {
  if (!command.startsWith(RUNTIME_HOME_PREFIX) || !command.endsWith(RUNTIME_HOME_SUFFIX)) {
    return null
  }
  const ostypeIdx = command.indexOf(RUNTIME_HOME_OSTYPE_SWITCH, RUNTIME_HOME_PREFIX.length)
  const end = command.length - RUNTIME_HOME_SUFFIX.length
  const posixIdx = ostypeIdx === -1 ? -1 : command.lastIndexOf(RUNTIME_HOME_POSIX_SWITCH, end)
  if (ostypeIdx === -1 || posixIdx <= ostypeIdx + RUNTIME_HOME_OSTYPE_SWITCH.length) {
    return null
  }
  const win = command.slice(ostypeIdx + RUNTIME_HOME_OSTYPE_SWITCH.length, posixIdx).trim()
  if (!win.startsWith('if ') || !win.endsWith('; fi')) {
    return null
  }
  let pos =
    'if '.length +
    (win.startsWith(WINDOWS_BRANCH_PANE_GUARD, 3) ? WINDOWS_BRANCH_PANE_GUARD.length : 0)
  if (!win.startsWith('[ -f ', pos)) {
    return null
  }
  pos += '[ -f '.length
  const body = win.slice(0, -'; fi'.length)
  const parts: string[] = []
  for (const marker of WINDOWS_BRANCH_MARKERS) {
    const idx = body.indexOf(marker, pos)
    if (idx === -1) {
      return null
    }
    parts.push(body.slice(pos, idx))
    pos = idx + marker.length
  }
  parts.push(body.slice(pos))
  return parts[0] === parts[4]
    ? {
        missingFallback: command.slice(RUNTIME_HOME_PREFIX.length, ostypeIdx),
        windowsScript: parts[0],
        windowsPsInvocation: parts[2],
        windowsPsFallback: parts[3],
        windowsFinalFallback: parts[5],
        posixBranch: command.slice(posixIdx + RUNTIME_HOME_POSIX_SWITCH.length, end)
      }
    : null
}
