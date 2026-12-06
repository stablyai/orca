import { resolveEnvProxyUrlForWebSocket } from '../../shared/network/websocket/env-proxy-websocket-agent'
import { resolveConfiguredOrSystemProxyEnv } from './system-proxy-child-env'

/**
 * The HTTP(S) proxy a main-process WebSocket to `target` should tunnel through, in the same order as
 * child processes: the inherited proxy environment, then Orca's proxy setting, then the OS proxy
 * (PAC included) as the Chromium session resolves it. SOCKS-only routes, lookups that time out and
 * hosts without a session fall back to the environment alone, which was the only source before.
 */
export async function resolveWebSocketProxy(target: URL): Promise<URL | null> {
  const httpTarget = new URL(target.href)
  httpTarget.protocol = target.protocol === 'wss:' ? 'https:' : 'http:'
  let env: NodeJS.ProcessEnv | undefined
  try {
    env = (await resolveConfiguredOrSystemProxyEnv(undefined, { targetUrls: [httpTarget.href] }))
      .env
  } catch {
    env = undefined
  }
  return resolveEnvProxyUrlForWebSocket(target, env ?? process.env)
}
