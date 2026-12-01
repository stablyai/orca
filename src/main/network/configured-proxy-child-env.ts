import {
  buildConfiguredProxyEnv,
  getProxyBypassRulesFromEnvironment,
  PROXY_ENV_KEYS,
  withLoopbackProxyBypass
} from '../../shared/network/network-proxy'
import { readNetworkProxySettings } from '../browser/network/execution-routes/browser-network-proxy-settings-source'

const GO_NET_HTTP_UNSUPPORTED_PROXY_PROTOCOLS = new Set(['socks:', 'socks4:'])
const PROXY_URL_KEYS = new Set(PROXY_ENV_KEYS.map((key) => key.toLowerCase()))

// For Go-based CLIs such as glab: unlike buildConfiguredProxyEnv's shared policy, an inherited
// proxy env wins and NO_PROXY is unioned so no working setup regresses.
export function withConfiguredProxyEnv(
  env: NodeJS.ProcessEnv | undefined,
  settings = readNetworkProxySettings()
): NodeJS.ProcessEnv | undefined {
  const baseEnv = env ?? process.env
  const hasInheritedProxy = Object.entries(baseEnv).some(
    ([key, value]) => PROXY_URL_KEYS.has(key.toLowerCase()) && Boolean(value?.trim())
  )
  // An inherited proxy keeps its own bypass list, but a local provider must still stay direct.
  const bypassed = withLoopbackProxyBypass(baseEnv)
  const proxyEnv = buildConfiguredProxyEnv(settings)
  const proxyUrl = proxyEnv.HTTPS_PROXY
  if (!proxyUrl || GO_NET_HTTP_UNSUPPORTED_PROXY_PROTOCOLS.has(new URL(proxyUrl).protocol)) {
    if (env === undefined && bypassed === baseEnv) {
      return undefined
    }
    return bypassed === baseEnv ? env : bypassed
  }
  if (hasInheritedProxy) {
    return bypassed
  }
  const bypassRules = [
    ...getProxyBypassRulesFromEnvironment(baseEnv).split(';'),
    ...proxyEnv.NO_PROXY.split(',')
  ].filter(Boolean)
  const noProxy = [...new Set(bypassRules)].join(',')
  return { ...baseEnv, ...proxyEnv, NO_PROXY: noProxy, no_proxy: noProxy }
}
