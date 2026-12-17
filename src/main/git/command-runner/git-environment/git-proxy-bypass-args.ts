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
    for (const urlScheme of scheme ? [scheme] : ['http', 'https']) {
      const arg = `http.${urlScheme}://${authority}.proxy=`
      if (used + arg.length + 4 > MAX_BYPASS_ARGS_CHARS) {
        return args
      }
      args.push('-c', arg)
      used += arg.length + 4
    }
  }
  return args
}
