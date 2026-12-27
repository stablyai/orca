import path from 'node:path'
import { normalizeCommandBasename } from '#shared/agent-launch/catalog/agent-executable-identity'

function pathApiFor(platform: NodeJS.Platform): typeof path.posix {
  return platform === 'win32' ? path.win32 : path.posix
}

/** Bun on POSIX resolves script paths through the physical filesystem, unlike Node's lexical normalization. */
export function isPosixBunScriptRuntime(
  runtimeCommand: string,
  platform: NodeJS.Platform
): boolean {
  return platform !== 'win32' && normalizeCommandBasename(runtimeCommand) === 'bun'
}

export function resolveDependencyPathWithoutNormalizingTraversal(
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

export function resolveScriptPathForRuntime(args: {
  scriptToken: string
  runtimeCommand: string
  platform: NodeJS.Platform
  cwd: string | undefined
}): string | null {
  const { scriptToken, runtimeCommand, platform, cwd } = args
  if (isPosixBunScriptRuntime(runtimeCommand, platform)) {
    return resolveDependencyPathWithoutNormalizingTraversal(scriptToken, platform, cwd)
  }
  const api = pathApiFor(platform)
  if (api.isAbsolute(scriptToken)) {
    return api.normalize(scriptToken)
  }
  return cwd ? api.resolve(cwd, scriptToken) : null
}
