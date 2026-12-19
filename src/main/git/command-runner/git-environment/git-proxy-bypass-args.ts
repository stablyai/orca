import {
  buildConfiguredProxyEnv,
  chromiumBypassRulesToExactTargets
} from '../../../../shared/network/network-proxy'
import { readNetworkProxySettings } from '../../../browser/network/execution-routes/browser-network-proxy-settings-source'
import { withSettingsProxyEnv } from '../../../network/configured-proxy-child-env'

// Windows CreateProcess caps the whole command line at 32,767 characters.
const MAX_BYPASS_ARGS_CHARS = 24_000

/** One Settings read for the child environment and its bypass arguments. */
export function gitProxyEnvironment(env: NodeJS.ProcessEnv | undefined): {
  env: NodeJS.ProcessEnv | undefined
  bypassArgs: string[]
} {
  const settings = readNetworkProxySettings()
  return {
    env: withSettingsProxyEnv(env, settings),
    bypassArgs: gitProxyBypassConfigArgs(settings)
  }
}

/** Settings bypass rules NO_PROXY widens, as empty per-URL proxies Git matches exactly. */
export function gitProxyBypassConfigArgs(settings = readNetworkProxySettings()): string[] {
  if (!buildConfiguredProxyEnv(settings).HTTPS_PROXY) {
    return []
  }
  const args: string[] = []
  let used = 0
  for (const { scheme, host, port } of chromiumBypassRulesToExactTargets(
    settings?.httpProxyBypassRules
  )) {
    const authority = port ? `${host}:${port}` : host
    const ruleArgs: string[] = []
    for (const urlScheme of scheme ? [scheme] : ['http', 'https']) {
      ruleArgs.push('-c', `http.${urlScheme}://${authority}.proxy=`)
    }
    const needed = ruleArgs.reduce((total, arg) => total + arg.length + 1, 0)
    if (used + needed > MAX_BYPASS_ARGS_CHARS) {
      return args
    }
    args.push(...ruleArgs)
    used += needed
  }
  return args
}
