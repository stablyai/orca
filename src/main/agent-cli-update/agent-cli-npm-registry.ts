import { runProcess } from '@orca/process-host'
import { resolveWindowsCommand } from '../windows/windows-command-paths'

// One `npm config get` probe to learn the registry; a missing npm must not stall the check for long.
const NPM_CONFIG_READ_MS = 5_000

// The registry npm itself installs from, so managed hosts keep release lookups on their approved
// mirror. Scoped packages resolve `<scope>:registry` before the global registry, whichever source
// names it, so a host can map `@anthropic-ai` to an approved mirror while everything else stays on
// the registry the environment picks; asking npm costs one process and only happens on the first
// lookup per update check cycle, outside the fresh-answer fast path.
export function httpRegistryUrl(value: string): string | null {
  try {
    const url = new URL(value.trim())
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return null
    }
    // Drop trailing slashes from the path only; a query value's trailing slash is token material.
    url.pathname = url.pathname.replace(/^(\/.+?)\/+$/, '$1')
    return url.toString()
  } catch {
    return null
  }
}

function envRegistry(env: NodeJS.ProcessEnv): string | null {
  return (
    httpRegistryUrl(env.npm_config_registry ?? '') ?? httpRegistryUrl(env.NPM_CONFIG_REGISTRY ?? '')
  )
}

async function npmConfigGet(
  key: string,
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal
): Promise<string> {
  if (signal?.aborted) {
    return ''
  }
  try {
    const result = await runProcess({
      // A bare name finds only npm.exe on Windows; installs ship npm.cmd.
      program: resolveWindowsCommand('npm', env),
      args: ['config', 'get', key],
      env,
      timeoutMs: NPM_CONFIG_READ_MS,
      maxOutputBytes: 1024,
      signal
    })
    // A truncated answer would be a silently incomplete URL; fall through to the next source.
    return result.code === 0 && !result.timedOut && !result.stdoutTruncated
      ? result.stdout.trim()
      : ''
  } catch {
    return ''
  }
}

export async function configuredNpmRegistry(
  pkg: string,
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal
): Promise<string> {
  const scope = pkg.startsWith('@') ? pkg.slice(0, pkg.indexOf('/')) : ''
  if (scope) {
    const scopedUrl = httpRegistryUrl(await npmConfigGet(`${scope}:registry`, env, signal))
    if (scopedUrl) {
      return scopedUrl
    }
  }
  const fromEnv = envRegistry(env)
  if (fromEnv) {
    return fromEnv
  }
  const registryUrl = httpRegistryUrl(await npmConfigGet('registry', env, signal))
  return registryUrl ?? 'https://registry.npmjs.org'
}
