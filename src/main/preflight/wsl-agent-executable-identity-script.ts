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

export const WSL_VERIFICATION_BEGIN = '__ORCA_STEP_LAUNCH_BEGIN__'
export const WSL_VERIFICATION_END = '__ORCA_STEP_LAUNCH_END__'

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
      preserveShellHome?: boolean
    }
  | {
      kind: 'env'
      agent: TuiAgent
      outer: WslScriptToken
      outerEnv: WslLookupEnv
      inner: WslScriptToken
      innerEnv: WslLookupEnv
      script?: WslScriptRuntime
      preserveShellHome?: boolean
    }
  | {
      kind: 'runtime'
      agent: TuiAgent
      outer: WslScriptToken
      outerEnv: WslLookupEnv
      script: WslScriptRuntime
      preserveShellHome?: boolean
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

function appendScriptTarget(lines: string[], runtime: WslScriptRuntime): boolean {
  appendResolvedPath(lines, '_orca_static_script', runtime.script)
  lines.push(...buildPosixPhysicalPathLines('_orca_static_script'))
  if (!appendEnvFileChecks(lines, runtime.runtimeArgs)) {
    return false
  }
  lines.push('_orca_static_target="$_orca_static_script"')
  return true
}

export function buildWslExecutableVerificationScript(
  request: WslExecutableVerificationRequest,
  options: { emitPaths: boolean }
): string {
  if (request.kind === 'invalid') {
    return 'exit 1'
  }
  const identity = getAgentExecutableStaticIdentity(request.agent)
  if (!identity) {
    return 'exit 1'
  }
  const preserveShellHome = request.preserveShellHome === true
  const lines = [
    buildPosixFallbackPathPrelude(),
    'case "${PWD-}" in /*) ;; *) exit 1 ;; esac',
    ...(preserveShellHome ? ['_orca_shell_home="${HOME-}"'] : []),
    ...envOverrideLines(request.outerEnv),
    ...(preserveShellHome ? [] : ['_orca_shell_home="$HOME"']),
    '_orca_static_outer=',
    '_orca_static_inner=',
    '_orca_static_script='
  ]
  appendLookup(lines, '_orca_static_outer', request.outer)
  if (request.kind === 'direct') {
    lines.push('_orca_static_target="$_orca_static_outer"')
  } else if (request.kind === 'env') {
    lines.push(...envOverrideLines(request.innerEnv))
    if (!preserveShellHome) {
      lines.push('_orca_shell_home="$HOME"')
    }
    appendLookup(lines, '_orca_static_inner', request.inner)
    if (request.script) {
      if (!appendScriptTarget(lines, request.script)) {
        return 'exit 1'
      }
    } else {
      lines.push('_orca_static_target="$_orca_static_inner"')
    }
  } else if (!appendScriptTarget(lines, request.script)) {
    return 'exit 1'
  }
  lines.push(...buildPosixStaticMarkerCheckLines(identity))
  if (options.emitPaths) {
    lines.push(
      `printf '%s\\0%s\\0%s\\0%s\\0%s' ${quotePosixShell(WSL_VERIFICATION_BEGIN)} "$_orca_static_outer" "$_orca_static_inner" "$_orca_static_script" ${quotePosixShell(WSL_VERIFICATION_END)}`
    )
  }
  lines.push('exit 0')
  return lines.join('\n')
}
