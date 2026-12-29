import path from 'node:path'
import {
  getAgentExecutableStaticIdentity,
  isScriptWrapperRuntime,
  matchStepScriptTarget,
  normalizeCommandBasename,
  resolveWrapperProbePrefixArgs
} from '#shared/agent-launch/catalog/agent-executable-identity'
import { collectRuntimeEnvFileArguments } from '#shared/agent-launch/catalog/agent-runtime-env-files'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import { buildPosixStaticMarkerCheckLines } from '../../agent-executable/agent-executable-posix-markers'
import {
  buildWslForegroundProcessScript,
  type WslForegroundAgentCandidate
} from './wsl-foreground-agent-processes'

export const WSL_FOREGROUND_VERIFIED = 'ORCA_WSL_FOREGROUND_VERIFIED'

const SYSTEM_PATH = '/usr/bin:/bin'

function buildGuestPathResolutionLines(variable: string): string[] {
  return [
    `case "$${variable}" in`,
    '  /*) ;;',
    `  *) ${variable}="\${_orca_verify_cwd%/}/$${variable}" ;;`,
    'esac'
  ]
}

function needsGuestCwd(token: string): boolean {
  return !token.startsWith('/')
}

function normalizeNodeEntryScript(token: string, cwd: string | null): string | null {
  if (path.posix.isAbsolute(token)) {
    return path.posix.normalize(token)
  }
  return cwd ? path.posix.normalize(path.posix.join(cwd, token)) : null
}

function buildEnvFileCheckLines(
  runtimeArgs: readonly string[],
  cwd: string | null
): string[] | null {
  const entries = collectRuntimeEnvFileArguments(runtimeArgs)
  if (!entries) {
    return null
  }
  const lines: string[] = []
  for (const entry of entries) {
    if (needsGuestCwd(entry.path) && !cwd) {
      return null
    }
    lines.push(`_orca_static_env=${quotePosixShell(entry.path)}`)
    lines.push(...buildGuestPathResolutionLines('_orca_static_env'))
    if (entry.required) {
      lines.push('if [ ! -f "$_orca_static_env" ]; then exit 1; fi')
    }
  }
  return lines
}

function buildLiveCheckLines(): string[] {
  return [
    '_orca_verify_live() {',
    '  s=$(cat "/proc/$_orca_verify_pid/stat" 2>/dev/null) || return 1',
    '  case "$s" in',
    '    *") "*) ;;',
    '    *) return 1 ;;',
    '  esac',
    '  r=${s##*) }',
    '  set -- $r',
    '  [ $# -ge 20 ] || return 1',
    '  case "$1" in',
    "    ''|T*|t*|Z*|X*|x*) return 1 ;;",
    '  esac',
    '  [ "${20}" = "$_orca_verify_start" ] || return 1',
    '  [ "$3" = "$_orca_verify_pgid" ] || return 1',
    '  [ "$5" = "$_orca_verify_tty" ] || return 1',
    '  [ "$6" = "$_orca_verify_tpgid" ] || return 1',
    '  x=$(readlink "/proc/$_orca_verify_pid/exe" 2>/dev/null) || return 1',
    '  [ "$x" = "$_orca_verify_exe" ] || return 1',
    '  if [ -n "${_orca_verify_argv_b64-}" ]; then',
    '    _orca_live_argv=$(head -c "$_orca_verify_argv_bytes" "/proc/$_orca_verify_pid/cmdline" 2>/dev/null | base64 | tr -d \'\\n\') || return 1',
    '    [ "$_orca_live_argv" = "$_orca_verify_argv_b64" ] || return 1',
    '  fi',
    '  tr \'\\0\' \'\\n\' < "/proc/$_orca_verify_pid/environ" 2>/dev/null | grep -Fx "ORCA_PANE_KEY=$_orca_verify_pane" >/dev/null 2>&1 || return 1',
    '}'
  ]
}

export function buildWslForegroundVerificationScript(
  args: WslForegroundAgentCandidate
): string | null {
  if (
    !args.paneKey ||
    !Number.isSafeInteger(args.pid) ||
    args.pid <= 0 ||
    !/^\d+$/.test(args.startToken) ||
    !Number.isSafeInteger(args.tty) ||
    args.tty <= 0 ||
    !Number.isSafeInteger(args.pgid) ||
    args.pgid <= 0 ||
    !Number.isSafeInteger(args.tpgid) ||
    args.tpgid <= 0 ||
    !path.posix.isAbsolute(args.executablePath) ||
    args.executablePath.endsWith(' (deleted)') ||
    (args.cwd !== null && !path.posix.isAbsolute(args.cwd))
  ) {
    return null
  }
  const identity = getAgentExecutableStaticIdentity(args.agent)
  if (!identity) {
    return null
  }
  const base = normalizeCommandBasename(args.executablePath)
  if (base === 'env' || base === 'sh' || base === 'bash') {
    return null
  }
  const lines = [
    `export PATH=${quotePosixShell(SYSTEM_PATH)}`,
    `_orca_verify_pid=${quotePosixShell(String(args.pid))}`,
    `_orca_verify_start=${quotePosixShell(args.startToken)}`,
    `_orca_verify_exe=${quotePosixShell(args.executablePath)}`,
    `_orca_verify_pane=${quotePosixShell(args.paneKey)}`,
    `_orca_verify_cwd=${quotePosixShell(args.cwd ?? '')}`,
    `_orca_verify_tty=${quotePosixShell(String(args.tty))}`,
    `_orca_verify_pgid=${quotePosixShell(String(args.pgid))}`,
    `_orca_verify_tpgid=${quotePosixShell(String(args.tpgid))}`,
    ...buildLiveCheckLines()
  ]
  const target = args.stepScriptTarget
  if (target && target.executablePath !== args.executablePath) {
    return null
  }
  if (target || isScriptWrapperRuntime(args.executablePath)) {
    const wrapperPrefix = target
      ? matchStepScriptTarget(args.commandTokens[0], args.commandTokens.slice(1), target)
      : resolveWrapperProbePrefixArgs(args.executablePath, args.commandTokens.slice(1))
    const scriptToken = wrapperPrefix?.at(-1)
    const argvHead = args.commandTokens[0]
    if (!wrapperPrefix || !scriptToken || !argvHead) {
      return null
    }
    if (needsGuestCwd(scriptToken) && !args.cwd) {
      return null
    }
    const envFileLines = buildEnvFileCheckLines(wrapperPrefix.slice(0, -1), args.cwd)
    if (!envFileLines) {
      return null
    }
    const staticScript =
      (target?.runtime ?? base) === 'bun'
        ? scriptToken
        : normalizeNodeEntryScript(scriptToken, args.cwd)
    if (!staticScript) {
      return null
    }
    const argvPrefix = [argvHead, ...wrapperPrefix]
    const argvBytes = Buffer.from(`${argvPrefix.join('\0')}\0`, 'utf8')
    lines.push(
      `_orca_verify_argv_b64=${quotePosixShell(argvBytes.toString('base64'))}`,
      `_orca_verify_argv_bytes=${quotePosixShell(String(argvBytes.length))}`,
      `_orca_static_script=${quotePosixShell(staticScript)}`,
      ...buildGuestPathResolutionLines('_orca_static_script'),
      ...envFileLines,
      '_orca_static_target=$_orca_static_script'
    )
  } else {
    lines.push('_orca_static_target="/proc/$_orca_verify_pid/exe"')
  }
  lines.push(
    '_orca_verify_live || exit 1',
    ...buildPosixStaticMarkerCheckLines(identity),
    buildWslForegroundProcessScript(args.paneKey),
    '_orca_verify_live || exit 1',
    `echo ${WSL_FOREGROUND_VERIFIED}`,
    'exit 0'
  )
  return lines.join('\n')
}
