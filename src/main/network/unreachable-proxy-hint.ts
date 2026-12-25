import { connect } from 'node:net'
import {
  resolveProviderChildEnv,
  type ProviderProcessLaunch
} from '../provider-process/provider-process-launch'

const PROXY_KEYS = ['https_proxy', 'all_proxy'] as const
const CONNECT_TIMEOUT_MS = 500

function readProxyEnv(env: NodeJS.ProcessEnv): { key: string; value: string } | null {
  for (const wanted of PROXY_KEYS) {
    // Upper case first, as curl and Go do; Windows env names are case-insensitive.
    const match = Object.entries(env)
      .filter(([key, value]) => key.toLowerCase() === wanted && value?.trim())
      .sort(([a], [b]) => (a === b ? 0 : a === wanted ? 1 : -1))[0]
    if (match?.[1]) {
      return { key: match[0], value: match[1].trim() }
    }
  }
  return null
}

function loopbackProxy(value: string): { origin: string; host: string; port: number } | null {
  let url: URL
  try {
    url = new URL(value.includes('://') ? value : `http://${value}`)
  } catch {
    return null
  }
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (host !== 'localhost' && host !== '::1' && !/^127\.\d+\.\d+\.\d+$/.test(host)) {
    return null
  }
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80))
  // Never echo credentials from the proxy URL.
  return { origin: `${url.protocol}//${url.host}`, host, port }
}

function refusesConnections(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port })
    const done = (refused: boolean): void => {
      socket.destroy()
      resolve(refused)
    }
    socket.setTimeout(CONNECT_TIMEOUT_MS, () => done(false))
    socket.once('connect', () => done(false))
    socket.once('error', (error: NodeJS.ErrnoException) => done(error.code === 'ECONNREFUSED'))
  })
}

/** Names a dead local proxy in a provider failure, which agents report only as a network or login error. */
export async function withUnreachableProxyHint<T>(
  error: T,
  launch: Pick<ProviderProcessLaunch, 'env' | 'envToDelete'>,
  inheritedEnv: NodeJS.ProcessEnv = process.env
): Promise<T> {
  if (!(error instanceof Error)) {
    return error
  }
  const proxy = readProxyEnv(resolveProviderChildEnv(launch, inheritedEnv))
  const local = proxy && loopbackProxy(proxy.value)
  if (!proxy || !local || !(await refusesConnections(local.host, local.port))) {
    return error
  }
  error.message += ` (${proxy.key}=${local.origin} refused the connection; is the proxy running on that port?)`
  return error
}

/** agy answers session/new without models when its proxy is down. */
export function noModelsWithProxyHint(
  agent: string,
  launch: Pick<ProviderProcessLaunch, 'env' | 'envToDelete'>
): Promise<Error> {
  return withUnreachableProxyHint(new Error(`${agent} listed no models`), launch)
}
