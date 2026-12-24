export type ProxySession = {
  resolveProxy(url: string): Promise<string>
  setProxy(config: {
    mode?: 'system' | 'fixed_servers'
    proxyRules?: string
    proxyBypassRules?: string
  }): Promise<void>
  closeAllConnections?: () => Promise<void>
  resolveHost?(
    host: string,
    options?: { queryType?: 'A' | 'AAAA' }
  ): Promise<{ endpoints: { address: string; family: 'ipv4' | 'ipv6' | 'unspec' }[] }>
}

type ProxySessionResolver = (policy?: 'system') => ProxySession | null

let resolveDefaultProxySession: ProxySessionResolver | null = null

export function setDefaultProxySessionResolver(resolve: ProxySessionResolver | null): void {
  resolveDefaultProxySession = resolve
}

export function defaultProxySession(policy?: 'system'): ProxySession | null {
  return resolveDefaultProxySession?.(policy) ?? null
}
