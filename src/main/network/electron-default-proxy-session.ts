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

export type ProxyLookupSession = Pick<ProxySession, 'resolveProxy'>

let resolveDefaultProxySession: (() => ProxySession | null) | null = null

export function setDefaultProxySessionResolver(resolve: (() => ProxySession | null) | null): void {
  resolveDefaultProxySession = resolve
}

export function defaultProxySession(): ProxySession | null {
  return resolveDefaultProxySession?.() ?? null
}
