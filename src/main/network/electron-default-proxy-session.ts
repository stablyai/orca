export type ProxySession = {
  resolveProxy(url: string): Promise<string>
  setProxy(config: {
    mode?: 'system' | 'fixed_servers'
    proxyRules?: string
    proxyBypassRules?: string
  }): Promise<void>
  closeAllConnections?: () => Promise<void>
}

type ProxySessionResolver = (policy?: 'system') => ProxySession | null

let resolveDefaultProxySession: ProxySessionResolver | null = null

export function setDefaultProxySessionResolver(resolve: ProxySessionResolver | null): void {
  resolveDefaultProxySession = resolve
}

export function defaultProxySession(policy?: 'system'): ProxySession | null {
  return resolveDefaultProxySession?.(policy) ?? null
}
