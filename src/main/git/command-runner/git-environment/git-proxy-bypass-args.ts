import {
  buildConfiguredProxyEnv,
  chromiumBypassRulesToExactTargets
} from '../../../../shared/network/network-proxy'
import { readNetworkProxySettings } from '../../../browser/network/execution-routes/browser-network-proxy-settings-source'
import { withSettingsProxyEnv } from '../../../network/configured-proxy-child-env'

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
  for (const { scheme, host, port } of chromiumBypassRulesToExactTargets(
    settings?.httpProxyBypassRules
  )) {
    const authority = port ? `${host}:${port}` : host
    for (const urlScheme of scheme ? [scheme] : ['http', 'https']) {
      args.push('-c', `http.${urlScheme}://${authority}.proxy=`)
    }
  }
  return args
}
