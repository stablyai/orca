import path from 'node:path'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { getAgentExecutableStaticIdentity } from '#shared/agent-launch/catalog/agent-executable-identity'
import { collectRuntimeEnvFileArguments } from '#shared/agent-launch/catalog/agent-runtime-env-files'
import { buildPosixCommandPathLookupScript } from '#shared/shell/command-resolution/posix-command-path-lookup'
import { buildPosixFallbackPathPrelude } from '#shared/shell/command-resolution/posix-version-manager-bin-dirs'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import {
  buildPosixPhysicalPathLines,
  buildPosixStaticMarkerCheckLines
} from '../agent-executable/agent-executable-posix-markers'
import { isPosixBunScriptRuntime } from '../agent-executable/agent-executable-script-path'

export const WSL_VERIFICATION_BEGIN = '__ORCA_STEP_LAUNCH_BEGIN__'
export const WSL_VERIFICATION_END = '__ORCA_STEP_LAUNCH_END__'
export const WSL_MISSING_BEGIN = '__ORCA_STEP_LAUNCH_MISSING_BEGIN__'
export const WSL_MISSING_END = '__ORCA_STEP_LAUNCH_MISSING_END__'
export const WSL_EXECUTABLE_MISSING_EXIT_STATUS = 97

const MISSING_ROLE_FUNCTION_LINES = [
  '_orca_role_is_missing() {',
  '  case "$1" in /*) ;; *) return 1 ;; esac',
  '  if [ -e "$1" ] || [ -L "$1" ]; then return 1; fi',
  '  if [ ! -d / ] || [ ! -x / ]; then return 1; fi',
  '  _orca_missing_rest=${1#/}',
  '  _orca_missing_prefix=',
  '  while [ -n "$_orca_missing_rest" ]; do',
  '    case "$_orca_missing_rest" in',
  '      */*) _orca_missing_part=${_orca_missing_rest%%/*}; _orca_missing_rest=${_orca_missing_rest#*/} ;;',
  '      *) _orca_missing_part=$_orca_missing_rest; _orca_missing_rest= ;;',
  '    esac',
  '    if [ -z "$_orca_missing_part" ]; then continue; fi',
  '    _orca_missing_next="$_orca_missing_prefix/$_orca_missing_part"',
  '    if [ ! -e "$_orca_missing_next" ] && [ ! -L "$_orca_missing_next" ]; then return 0; fi',
  '    if [ ! -d "$_orca_missing_next" ] || [ ! -x "$_orca_missing_next" ]; then return 1; fi',
  '    _orca_missing_prefix=$_orca_missing_next',
  '  done',
  '  return 1',
  '}'
]

export type WslLookupEnv = { PATH?: string; HOME?: string }
export type WslScriptToken = { text: string; expandHome: boolean }
export type WslScriptRuntime = {
  script: WslScriptToken
  runtimeArgs: readonly WslScriptToken[]
}
export type WslRuntimeEnvFileCheck = { path: WslScriptToken; required: boolean }

export type WslExecutableVerificationRequest =
  | { kind: 'invalid' }
  | {
      kind: 'direct'
      agent: TuiAgent
      outer: WslScriptToken
      outerEnv: WslLookupEnv
    }
  | {
      kind: 'env'
      agent: TuiAgent
      outer: WslScriptToken
      outerEnv: WslLookupEnv
      inner: WslScriptToken
      innerEnv: WslLookupEnv
      script?: WslScriptRuntime
    }
  | {
      kind: 'runtime'
      agent: TuiAgent
      outer: WslScriptToken
      outerEnv: WslLookupEnv
      script: WslScriptRuntime
    }

export function pickWslLookupEnv(
  env: Readonly<Record<string, string | undefined>> | undefined
): WslLookupEnv {
  if (!env) {
    return {}
  }
  return {
    ...(env.PATH !== undefined ? { PATH: env.PATH } : {}),
    ...(env.HOME !== undefined ? { HOME: env.HOME } : {})
  }
}

export function mergeWslLookupEnv(...layers: (WslLookupEnv | undefined)[]): WslLookupEnv {
  const merged: WslLookupEnv = {}
  for (const layer of layers) {
    if (!layer) {
      continue
    }
    if (layer.PATH !== undefined) {
      merged.PATH = layer.PATH
    }
    if (layer.HOME !== undefined) {
      merged.HOME = layer.HOME
    }
  }
  return merged
}

export function resolveWslRuntimeEnvFileChecks(
  runtimeArgs: readonly WslScriptToken[]
): WslRuntimeEnvFileCheck[] | null {
  const entries = collectRuntimeEnvFileArguments(runtimeArgs.map((entry) => entry.text))
  if (!entries) {
    return null
  }
  const checks: WslRuntimeEnvFileCheck[] = []
  for (const entry of entries) {
    const current = runtimeArgs[entry.argIndex]
    if (!current) {
      return null
    }
    checks.push({
      path: {
        text: entry.path,
        expandHome: !entry.inline && current.expandHome && entry.path.startsWith('~/')
      },
      required: entry.required
    })
  }
  return checks
}

function envOverrideLines(env: WslLookupEnv): string[] {
  const lines: string[] = []
  if (env.PATH !== undefined) {
    lines.push(`export PATH=${quotePosixShell(env.PATH)}`)
  }
  if (env.HOME !== undefined) {
    lines.push(`export HOME=${quotePosixShell(env.HOME)}`)
  }
  return lines
}

function expandoPathLines(variable: string, token: WslScriptToken): string[] {
  if (token.expandHome && token.text.startsWith('~/')) {
    return [`${variable}="$_orca_shell_home/"${quotePosixShell(token.text.slice(2))}`]
  }
  return [`${variable}=${quotePosixShell(token.text)}`]
}

function lookupLines(token: WslScriptToken): string[] {
  if (token.expandHome && token.text.startsWith('~/')) {
    return [
      `_orca_probe_cmd="$_orca_shell_home/"${quotePosixShell(token.text.slice(2))}`,
      buildPosixCommandPathLookupScript(
        { kind: 'shell-variable', name: '_orca_probe_cmd' },
        { skipWindowsMountDirs: true }
      )
    ]
  }
  return [
    buildPosixCommandPathLookupScript(
      { kind: 'literal', value: token.text },
      { skipWindowsMountDirs: true }
    )
  ]
}

function appendLookup(lines: string[], variable: string, token: WslScriptToken): void {
  lines.push(
    ...lookupLines(token),
    'if [ -z "$resolved" ]; then exit 1; fi',
    `${variable}="$resolved"`
  )
  lines.push(`case "$${variable}" in /*) ;; *) exit 1 ;; esac`)
  lines.push(...buildPosixPhysicalPathLines(variable))
}

function appendResolvedPath(lines: string[], variable: string, token: WslScriptToken): void {
  lines.push(...expandoPathLines(variable, token))
  const expandsHome = token.expandHome && token.text.startsWith('~/')
  if (!expandsHome && !token.text.startsWith('/')) {
    lines.push('case "${PWD-}" in /*) ;; *) exit 1 ;; esac', `${variable}="\${PWD%/}/$${variable}"`)
  }
  lines.push(`case "$${variable}" in /*) ;; *) exit 1 ;; esac`)
}

function appendEnvFileChecks(lines: string[], runtimeArgs: readonly WslScriptToken[]): boolean {
  const checks = resolveWslRuntimeEnvFileChecks(runtimeArgs)
  if (!checks) {
    return false
  }
  for (const check of checks) {
    appendResolvedPath(lines, '_orca_static_env', check.path)
    if (check.required) {
      lines.push('if [ ! -f "$_orca_static_env" ] || [ ! -r "$_orca_static_env" ]; then exit 1; fi')
    }
  }
  return true
}

function appendScriptPath(lines: string[], script: WslScriptToken, lexical: boolean): void {
  appendResolvedPath(lines, '_orca_static_script', script)
  if (lexical && !script.text.startsWith('/')) {
    // Node normalizes the full path after the shell expands HOME, before following symlinks.
    lines.push(
      '_orca_rest=${_orca_static_script#/}/',
      '_orca_static_script=',
      'while [ -n "$_orca_rest" ]; do',
      '  _orca_part=${_orca_rest%%/*}',
      '  _orca_rest=${_orca_rest#*/}',
      '  case "$_orca_part" in',
      '    ""|.) ;;',
      '    ..) _orca_static_script=${_orca_static_script%/*} ;;',
      '    *) _orca_static_script="$_orca_static_script/$_orca_part" ;;',
      '  esac',
      'done'
    )
  }
  lines.push(...buildPosixPhysicalPathLines('_orca_static_script'))
}

function appendMissingRoleProbe(lines: string[], variable: string, token: WslScriptToken): void {
  lines.push(
    `${variable}=`,
    `if _orca_role_is_missing ${quotePosixShell(token.text)}; then ${variable}=1; fi`
  )
}

export function buildWslExecutableVerificationScript(
  request: WslExecutableVerificationRequest,
  options: { emitPaths: boolean; reportMissing?: boolean }
): string {
  if (request.kind === 'invalid') {
    return 'exit 1'
  }
  const identity = getAgentExecutableStaticIdentity(request.agent)
  if (!identity) {
    return 'exit 1'
  }
  const reportMissing = options.reportMissing === true
  const scriptRuntimeCommand =
    request.kind === 'env'
      ? request.inner.text
      : request.kind === 'runtime'
        ? request.outer.text
        : ''
  const lexicalScript = !isPosixBunScriptRuntime(scriptRuntimeCommand, 'linux')
  const lines = [
    buildPosixFallbackPathPrelude(),
    'case "${PWD-}" in /*) ;; *) exit 1 ;; esac',
    '_orca_shell_home="${HOME-}"',
    ...envOverrideLines(request.outerEnv),
    '_orca_static_outer=',
    '_orca_static_inner=',
    '_orca_static_script=',
    '_orca_static_target='
  ]
  if (reportMissing) {
    lines.push(
      '_orca_missing_outer=',
      '_orca_missing_inner=',
      '_orca_missing_script=',
      ...MISSING_ROLE_FUNCTION_LINES
    )
  }

  const lookupRole = (variable: string, token: WslScriptToken, missingVariable: string): void => {
    if (!reportMissing || !token.text.startsWith('/')) {
      appendLookup(lines, variable, token)
      return
    }
    appendMissingRoleProbe(lines, missingVariable, token)
    lines.push(`if [ -z "$${missingVariable}" ]; then`)
    appendLookup(lines, variable, token)
    lines.push('fi')
  }

  const scriptTarget = (runtime: WslScriptRuntime, missingVariable: string): boolean => {
    const original = runtime.script
    const absolute = original.text.startsWith('/')
    const script =
      lexicalScript && absolute
        ? { ...original, text: path.posix.normalize(original.text) }
        : original
    if (reportMissing && absolute) {
      appendMissingRoleProbe(lines, missingVariable, script)
      lines.push(`if [ -z "$${missingVariable}" ]; then`)
    }
    appendScriptPath(lines, script, lexicalScript)
    if (reportMissing && absolute) {
      lines.push('fi')
    }
    // Required env-files still fail closed when the script itself is absent.
    return appendEnvFileChecks(lines, runtime.runtimeArgs)
  }

  const setTarget = (roleVariable: string, missingVariable: string): void => {
    if (!reportMissing) {
      lines.push(`_orca_static_target="$${roleVariable}"`)
      return
    }
    lines.push(
      `if [ -z "$${missingVariable}" ]; then _orca_static_target="$${roleVariable}"; else _orca_static_target=; fi`
    )
  }

  lookupRole('_orca_static_outer', request.outer, '_orca_missing_outer')
  if (request.kind === 'direct') {
    setTarget('_orca_static_outer', '_orca_missing_outer')
  } else if (request.kind === 'env') {
    lines.push(...envOverrideLines(request.innerEnv))
    lookupRole('_orca_static_inner', request.inner, '_orca_missing_inner')
    if (request.script) {
      if (!scriptTarget(request.script, '_orca_missing_script')) {
        return 'exit 1'
      }
      setTarget('_orca_static_script', '_orca_missing_script')
    } else {
      setTarget('_orca_static_inner', '_orca_missing_inner')
    }
  } else if (!scriptTarget(request.script, '_orca_missing_script')) {
    return 'exit 1'
  } else {
    setTarget('_orca_static_script', '_orca_missing_script')
  }
  if (reportMissing) {
    lines.push('if [ -n "$_orca_static_target" ]; then')
    lines.push(...buildPosixStaticMarkerCheckLines(identity))
    lines.push('fi')
    lines.push(
      'if [ -n "$_orca_missing_outer$_orca_missing_inner$_orca_missing_script" ]; then',
      `  printf '%s\\0%s\\0%s\\0%s\\0%s' ${quotePosixShell(WSL_MISSING_BEGIN)} "$_orca_missing_outer" "$_orca_missing_inner" "$_orca_missing_script" ${quotePosixShell(WSL_MISSING_END)}`,
      `  exit ${WSL_EXECUTABLE_MISSING_EXIT_STATUS}`,
      'fi'
    )
  } else {
    lines.push(...buildPosixStaticMarkerCheckLines(identity))
  }
  if (options.emitPaths) {
    lines.push(
      `printf '%s\\0%s\\0%s\\0%s\\0%s' ${quotePosixShell(WSL_VERIFICATION_BEGIN)} "$_orca_static_outer" "$_orca_static_inner" "$_orca_static_script" ${quotePosixShell(WSL_VERIFICATION_END)}`
    )
  }
  lines.push('exit 0')
  return lines.join('\n')
}
