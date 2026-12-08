import {
  buildConfiguredProxyEnv,
  chromiumBypassRulesToExactTargets
} from '../../../../shared/network/network-proxy'
import { readNetworkProxySettings } from '../../../browser/network/execution-routes/browser-network-proxy-settings-source'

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
