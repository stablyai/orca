import {
  buildConfiguredProxyEnv,
  chromiumBypassRulesToExactTargets
} from '../../../../shared/network/network-proxy'
import { readNetworkProxySettings } from '../../../browser/network/execution-routes/browser-network-proxy-settings-source'
import { withSettingsProxyEnv } from '../../../network/configured-proxy-child-env'
import type { ResolvedCommand } from '../host-routing/wsl-command-resolution'
import type { GitCommandClass } from '../../../../shared/git/commands/git-command-classification'

// Windows CreateProcess caps the whole command line at 32,767 characters.
const MAX_BYPASS_ARGS_CHARS = 24_000

/** Git matches IPv6 hosts literally, so keep the rule spelling and add the canonical one. */
function ipv6Spellings(host: string): string[] {
  if (!host.startsWith('[')) {
    return [host]
  }
  try {
    const canonical = new URL(`http://${host}`).hostname
    return canonical === host ? [host] : [host, canonical]
  } catch {
    return [host]
  }
}

function bypassKeys(settings: Parameters<typeof buildConfiguredProxyEnv>[0]): string[] {
  const keys: string[] = []
  for (const { scheme, host, port } of chromiumBypassRulesToExactTargets(
    settings?.httpProxyBypassRules
  )) {
    const authorities = ipv6Spellings(host).map((spelling) =>
      port ? `${spelling}:${port}` : spelling
    )
    for (const urlScheme of scheme ? [scheme] : ['http', 'https']) {
      for (const authority of authorities) {
        keys.push(`http.${urlScheme}://${authority}.proxy`)
      }
    }
  }
  return keys
}

/** Git reads per-URL proxies from argv, or from GIT_CONFIG_PARAMETERS when Windows would overflow. */
function buildBypassConfig(
  settings: ReturnType<typeof readNetworkProxySettings>,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv
): { args: string[]; env: Record<string, string> } {
  if (!buildConfiguredProxyEnv(settings).HTTPS_PROXY) {
    return { args: [], env: {} }
  }
  const keys = bypassKeys(settings)
  const args = keys.flatMap((key) => ['-c', `${key}=`])
  if (platform !== 'win32') {
    return { args, env: {} }
  }
  const size = args.reduce((total, arg) => total + arg.length + 1, 0)
  if (size <= MAX_BYPASS_ARGS_CHARS) {
    return { args, env: {} }
  }
  // Why GIT_CONFIG_PARAMETERS: it is the encoding `git -c` itself exports, so later entries win over
  // earlier ones and over inherited configuration, and every supported Git (>= 2.25) reads it.
  // Why 'key=' and not 'key'='': Git before 2.31 only dequotes the older one-word form.
  const entries = keys.map((key) => `'${key}='`).join(' ')
  const inherited = env.GIT_CONFIG_PARAMETERS?.trim()
  return {
    args: [],
    env: { GIT_CONFIG_PARAMETERS: inherited ? `${inherited} ${entries}` : entries }
  }
}

/** One Settings read for the child environment and its bypass arguments. */
export function gitProxyEnvironment(
  env: NodeJS.ProcessEnv | undefined,
  platform: NodeJS.Platform = process.platform
): {
  env: NodeJS.ProcessEnv | undefined
  bypassArgs: string[]
  bypassEnv: Record<string, string>
} {
  const settings = readNetworkProxySettings()
  const config = buildBypassConfig(settings, platform, env ?? process.env)
  const proxied = withSettingsProxyEnv(env, settings, platform)
  return {
    env: proxied && Object.keys(config.env).length > 0 ? { ...proxied, ...config.env } : proxied,
    bypassArgs: config.args,
    bypassEnv: config.env
  }
}

/** Settings bypass rules NO_PROXY widens, as empty per-URL proxies Git matches exactly. */
export function gitProxyBypassConfigArgs(
  settings = readNetworkProxySettings(),
  platform: NodeJS.Platform = process.platform
): string[] {
  return buildBypassConfig(settings, platform, process.env).args
}

/** Adds the per-URL overrides in front of a resolved Git command. */
export function withBypassArgs(
  command: ResolvedCommand,
  bypass: readonly string[]
): ResolvedCommand {
  return bypass.length > 0 ? { ...command, args: [...bypass, ...command.args] } : command
}

/** Local network Git gets the Settings proxy and bypass; a WSL guest cannot reach this computer's. */
export function withLocalGitProxy<T extends { env?: NodeJS.ProcessEnv }>(
  commandClass: GitCommandClass,
  options: T,
  wsl: unknown
): { options: T; bypassArgs: string[] } {
  const proxy = commandClass === 'network' && !wsl ? gitProxyEnvironment(options.env) : null
  return proxy
    ? { options: { ...options, env: proxy.env }, bypassArgs: proxy.bypassArgs }
    : { options, bypassArgs: [] }
}
