import path from 'node:path'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import {
  isScriptWrapperRuntime,
  normalizeCommandBasename,
  resolveWrapperProbePrefixArgs
} from '#shared/agent-launch/catalog/agent-executable-identity'
import { collectRuntimeEnvFileArguments } from '#shared/agent-launch/catalog/agent-runtime-env-files'
import { resolveCommandOnLocalPath } from '../command-path/command-path-resolver'
import { mergeEnvAssignments, readDependencyFileStamp } from './local-agent-executable-resolution'

const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/

export type LocalExecutableStaticIdentityInput = {
  agent: TuiAgent
  executablePath: string
  /** Wrapper prefix arguments (for example `--no-warnings script.mjs` or `FOO=bar step`), never agent args. */
  wrapperPrefixArgs?: readonly string[]
  env?: NodeJS.ProcessEnv
  extraEnv?: Record<string, string>
  cwd?: string
  platform?: NodeJS.Platform
}

type EnvFileDependency = { path: string; required: boolean }

type ResolvedStaticTarget = {
  filePath: string
  envFiles: readonly EnvFileDependency[]
  platform: NodeJS.Platform
}

function pathApiFor(platform: NodeJS.Platform): typeof path.posix {
  return platform === 'win32' ? path.win32 : path.posix
}

function hasPathSeparator(value: string, platform: NodeJS.Platform): boolean {
  return value.includes('/') || (platform === 'win32' && value.includes('\\'))
}

function resolveTokenPath(
  token: string,
  platform: NodeJS.Platform,
  cwd: string | undefined
): string | null {
  const api = pathApiFor(platform)
  if (api.isAbsolute(token)) {
    return api.normalize(token)
  }
  return cwd ? api.resolve(cwd, token) : null
}

function resolveDependencyPathWithoutNormalizingTraversal(
  token: string,
  platform: NodeJS.Platform,
  cwd: string | undefined
): string | null {
  const api = pathApiFor(platform)
  if (api.isAbsolute(token)) {
    return token
  }
  if (!cwd) {
    return null
  }
  const separator = cwd.endsWith('/') || (platform === 'win32' && cwd.endsWith('\\')) ? '' : api.sep
  return `${cwd}${separator}${token}`
}

async function resolveExecutableToken(
  token: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  cwd: string | undefined
): Promise<string | null> {
  const api = pathApiFor(platform)
  let candidate = token
  if (hasPathSeparator(token, platform) && !api.isAbsolute(token)) {
    const resolved = resolveTokenPath(token, platform, cwd)
    if (!resolved) {
      return null
    }
    candidate = resolved
  }
  return resolveCommandOnLocalPath(candidate, { env, platform, cwd })
}

function resolveScriptRuntimeTarget(
  runtimeCommand: string,
  runtimeArgs: readonly string[],
  platform: NodeJS.Platform,
  cwd: string | undefined
): ResolvedStaticTarget | null {
  const normalized = resolveWrapperProbePrefixArgs(runtimeCommand, runtimeArgs)
  const scriptToken = normalized?.at(-1)
  if (!normalized || !scriptToken) {
    return null
  }
  const scriptPath = resolveTokenPath(scriptToken, platform, cwd)
  if (!scriptPath) {
    return null
  }
  const envFiles = collectRuntimeEnvFileArguments(normalized.slice(0, -1))
  return envFiles ? { filePath: scriptPath, envFiles, platform } : null
}

export async function resolveLocalStaticTarget(
  input: LocalExecutableStaticIdentityInput
): Promise<ResolvedStaticTarget | null> {
  const platform = input.platform ?? process.platform
  const baseEnv = input.env ?? process.env
  const effectiveEnv = input.extraEnv
    ? mergeEnvAssignments(baseEnv, input.extraEnv, platform)
    : baseEnv
  const prefixArgs = input.wrapperPrefixArgs ?? []
  const outerBase = normalizeCommandBasename(input.executablePath)

  if (isScriptWrapperRuntime(input.executablePath)) {
    return resolveScriptRuntimeTarget(input.executablePath, prefixArgs, platform, input.cwd)
  }

  if (outerBase === 'env') {
    const normalized = resolveWrapperProbePrefixArgs(input.executablePath, prefixArgs)
    if (!normalized) {
      return null
    }
    const assignments: Record<string, string> = {}
    let index = 0
    while (index < normalized.length && ENV_ASSIGNMENT_RE.test(normalized[index])) {
      const assignment = normalized[index]
      const equals = assignment.indexOf('=')
      assignments[assignment.slice(0, equals)] = assignment.slice(equals + 1)
      index += 1
    }
    const innerCommand = normalized[index]
    if (!innerCommand || innerCommand.startsWith('-')) {
      return null
    }
    const innerEnv = mergeEnvAssignments(effectiveEnv, assignments, platform)
    const innerExecutable = await resolveExecutableToken(
      innerCommand,
      innerEnv,
      platform,
      input.cwd
    )
    if (!innerExecutable) {
      return null
    }
    if (isScriptWrapperRuntime(innerCommand)) {
      return resolveScriptRuntimeTarget(
        innerCommand,
        normalized.slice(index + 1),
        platform,
        input.cwd
      )
    }
    return { filePath: innerExecutable, envFiles: [], platform }
  }

  if (prefixArgs.length > 0) {
    return null
  }
  return { filePath: input.executablePath, envFiles: [], platform }
}

export async function resolveEnvFileStamps(
  envFiles: readonly EnvFileDependency[],
  platform: NodeJS.Platform,
  cwd: string | undefined
): Promise<{ valid: false } | { valid: true; stamps: string[] } | null> {
  const stamps: string[] = []
  for (const dependency of envFiles) {
    const resolved = resolveDependencyPathWithoutNormalizingTraversal(
      dependency.path,
      platform,
      cwd
    )
    if (!resolved) {
      return null
    }
    const stamp = await readDependencyFileStamp(resolved)
    if (!stamp) {
      return null
    }
    if (stamp.kind === 'missing') {
      if (dependency.required) {
        return { valid: false }
      }
      stamps.push(`missing:${resolved}`)
      continue
    }
    stamps.push(stamp.stamp)
  }
  return { valid: true, stamps }
}
