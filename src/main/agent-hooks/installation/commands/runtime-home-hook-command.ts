import { HOOK_PARENT_CAPTURE } from '../scripts/hook-process-capture'
import {
  buildPosixPaneEarlyExitCommand,
  buildPosixPaneGuardTest,
  POSIX_HOOK_NEUTRAL_JSON_EXEC_DRAIN_COMMAND,
  POSIX_HOOK_STDIN_DRAIN_COMMAND,
  WINDOWS_GIT_BASH_HOOK_ENVIRONMENT_GUARD,
  WINDOWS_POWERSHELL_HOOK_ENVIRONMENT_GUARD
} from '../scripts/hook-stdin-contract'
import {
  encodeWindowsPowerShellHookCommand,
  WINDOWS_POWERSHELL_HOOK_SWITCHES
} from './windows-powershell-hook-launcher'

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
  const paneGuard = options.requirePane
    ? `${buildPosixPaneGuardTest({ acceptScrubSafeAlias: true })} && `
    : ''
  const parentCapture =
    scriptBaseName === 'claude-hook' || scriptBaseName === 'openclaude-hook'
      ? HOOK_PARENT_CAPTURE
      : ''
  return `if ${paneGuard}${homeGuard}[ -f ${posixScript} ] && [ -r ${posixScript} ] && [ -x ${posixScript} ]; then ${parentCapture}/bin/sh ${posixScript}; else ${missingScriptFallback}; fi`
}

// Claude echoes this command after /compact; keep it short while exiting before HOME/stdin outside Orca.
export function wrapRuntimeHomePosixHookCommand(scriptBaseName: string): string {
  assertManagedScriptBaseName(scriptBaseName)
  const paneExit = buildPosixPaneEarlyExitCommand({ acceptScrubSafeAlias: true })
  return `${paneExit}; ${buildPosixBranch(scriptBaseName, POSIX_HOOK_STDIN_DRAIN_COMMAND, {
    requireHome: true
  })}`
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
  // Silent hooks exit before dispatch. Older matchers require the inner branches without pane guards.
  const includeWindowsPaneGuard = neutralJson && options.includeWindowsPaneGuard !== false
  const encodedCommand = encodeWindowsPowerShellHookCommand(
    powershellCommand,
    includeWindowsPaneGuard
      ? { paneGuardFallback: options.neutralJsonWhenMissing ? '{}' : null }
      : {}
  )
  // Match native launcher switches to preserve AV compatibility across both entry paths.
  const powershellInvocation = `${powershell} ${WINDOWS_POWERSHELL_HOOK_SWITCHES} -EncodedCommand ${encodedCommand}`
  const encodedWindowsBranch = `if [ -f ${powershell} ]; then ${powershellInvocation}; else ${windowsMissingScriptFallback}; fi`
  const windowsPanePrefix = includeWindowsPaneGuard
    ? `${buildPosixPaneGuardTest({ acceptScrubSafeAlias: true })} && `
    : ''
  const windowsBranch = `if ${windowsPanePrefix}[ -f ${windowsScript} ]; then case "\${HOME-}" in ${WINDOWS_GIT_BASH_RUNTIME_HOME_UNSAFE}) ${encodedWindowsBranch} ;; *) ${windowsScript} ;; esac; else ${windowsMissingScriptFallback}; fi`
  const posixBranch = buildPosixBranch(scriptBaseName, posixMissingScriptFallback, {
    requirePane: Boolean(options.neutralJsonWhenMissing)
  })
  const runtimeWrapper = `if [ -z "\${HOME-}" ]; then ${missingScriptFallback}; else case "\${OSTYPE-}" in msys*|cygwin*|win32*) ${windowsBranch} ;; *) ${posixBranch} ;; esac; fi`
  if (options.neutralJsonWhenMissing) {
    // Keep the base form on reply-printing hooks until a release ships early-exit recognition.
    return runtimeWrapper
  }
  const paneExit = buildPosixPaneEarlyExitCommand({ acceptScrubSafeAlias: true })
  return `${paneExit}; ${runtimeWrapper}`
}

const WINDOWS_BRANCH_MARKERS = [
  ' ]; then case "${HOME-}" in ',
  ') if [ -f "${SYSTEMROOT-}/System32/WindowsPowerShell/v1.0/powershell.exe" ]; then ',
  '; else ',
  '; fi ;; *) ',
  ' ;; esac; else '
] as const
const WINDOWS_SCRIPT_OPERAND = /^"\$\{HOME-\}\/\.orca\/agent-hooks\/([A-Za-z0-9_-]+)\.cmd"$/

/** Monotonic O(N) parser for Orca's runtime-home shell wrapper; avoids backtracking on malformed input. */
export function parseOrcaRuntimeHomeCommand(
  command: string
): [string, string, string, string, string, string, string] | null {
  const pre = 'if [ -z "${HOME-}" ]; then '
  const mid = '; else case "${OSTYPE-}" in msys*|cygwin*|win32*) '
  const suf = ' ;; esac; fi'
  if (!command.startsWith(pre) || !command.endsWith(suf)) {
    return null
  }
  const ostypeIdx = command.indexOf(mid, pre.length)
  const end = command.length - suf.length
  const posixIdx = ostypeIdx === -1 ? -1 : command.lastIndexOf(' ;; *) ', end)
  if (ostypeIdx === -1 || posixIdx <= ostypeIdx + mid.length) {
    return null
  }
  const win = command.slice(ostypeIdx + mid.length, posixIdx).trim()
  const guard = '[ -n "${ORCA_PANE_KEY-}${ORCA_AGENT_PANE-}" ] && '
  let pos = 3 + (win.startsWith(guard, 3) ? guard.length : 0)
  if (!win.startsWith('if ') || !win.endsWith('; fi') || !win.startsWith('[ -f ', pos)) {
    return null
  }
  pos += 5
  const body = win.slice(0, -4)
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
  const scriptMatch = parts[0].match(WINDOWS_SCRIPT_OPERAND)
  if (
    parts[0] !== parts[4] ||
    parts[1] !== WINDOWS_GIT_BASH_RUNTIME_HOME_UNSAFE ||
    !parts[3].trim() ||
    !scriptMatch
  ) {
    return null
  }
  const missing = command.slice(pre.length, ostypeIdx)
  return [
    missing,
    parts[0],
    parts[2],
    parts[3],
    parts[5],
    command.slice(posixIdx + 7, end),
    scriptMatch[1]
  ]
}
