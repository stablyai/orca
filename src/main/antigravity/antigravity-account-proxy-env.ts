import {
  normalizeAntigravityProxyBypassRules,
  normalizeAntigravityProxyUrl,
  redactAntigravityProxyUrl
} from '../../shared/agent-accounts/antigravity/antigravity-account-proxy'

export class AntigravityAccountProxyError extends Error {
  readonly code = 'antigravity_account_proxy_invalid' as const
  constructor(message: string) {
    super(message)
    this.name = 'AntigravityAccountProxyError'
  }
}

export const ANTIGRAVITY_LOOPBACK_NO_PROXY = ['localhost', '127.0.0.1', '::1'] as const

export type ResolvedAntigravityAccountProxy =
  | { kind: 'configured'; proxyUrl: string; bypassRules: readonly string[]; redacted: string }
  | { kind: 'invalid'; message: string }

const PROXY_ENV_CANONICAL_UPPER = new Set(['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY'])
const PROXY_ENV_KEYS = [
  'HTTP_PROXY',
  'http_proxy',
  'HTTPS_PROXY',
  'https_proxy',
  'ALL_PROXY',
  'all_proxy',
  'NO_PROXY',
  'no_proxy'
] as const

/** Resolves a stored account's proxy fields into a Fail-Closed descriptor (null when no proxy is bound). */
export function resolveStoredAntigravityAccountProxy(account: {
  proxyUrl?: string
  proxyBypassRules?: string
  proxyInvalid?: true
}): ResolvedAntigravityAccountProxy | null {
  if (account.proxyInvalid) {
    return {
      kind: 'invalid',
      message:
        'The proxy configured for this Antigravity account is invalid. Update or clear it in Settings before launching.'
    }
  }
  if (!account.proxyUrl) {
    return null
  }
  const normalizedUrl = normalizeAntigravityProxyUrl(account.proxyUrl)
  if (!normalizedUrl.ok || !normalizedUrl.value) {
    return {
      kind: 'invalid',
      message:
        normalizedUrl.message ??
        'The proxy configured for this Antigravity account is invalid. Update or clear it in Settings before launching.'
    }
  }
  const normalizedBypass = normalizeAntigravityProxyBypassRules(account.proxyBypassRules)
  if (!normalizedBypass.ok) {
    return { kind: 'invalid', message: normalizedBypass.message }
  }
  return {
    kind: 'configured',
    proxyUrl: normalizedUrl.value,
    bypassRules: normalizedBypass.rules,
    redacted: redactAntigravityProxyUrl(normalizedUrl.value)
  }
}

/** Builds the Fail-Closed proxy env overlay (throws AntigravityAccountProxyError if invalid). */
export function applyAntigravityAccountProxyEnv(
  env: Readonly<Record<string, string | undefined>>,
  envToDelete: readonly string[],
  proxy: ResolvedAntigravityAccountProxy | null,
  platform: NodeJS.Platform = process.platform
): { env: Record<string, string>; envToDelete: string[] } {
  const nextEnv: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) {
      nextEnv[key] = value
    }
  }
  const nextDelete = new Set(envToDelete)
  if (proxy === null) {
    return { env: nextEnv, envToDelete: [...nextDelete] }
  }
  if (proxy.kind === 'invalid') {
    throw new AntigravityAccountProxyError(proxy.message)
  }
  const checked = normalizeAntigravityProxyUrl(proxy.proxyUrl)
  if (!checked.ok || !checked.value) {
    throw new AntigravityAccountProxyError(
      checked.message ?? 'The proxy configured for this Antigravity account is invalid.'
    )
  }
  const canonicalKeys = new Set<string>(PROXY_ENV_KEYS)
  if (platform === 'win32') {
    for (const key of Object.keys(nextEnv)) {
      if (PROXY_ENV_CANONICAL_UPPER.has(key.toUpperCase())) {
        delete nextEnv[key]
        if (!canonicalKeys.has(key)) {
          nextDelete.add(key)
        }
      }
    }
    // Remove canonical keys from envToDelete so our freshly assigned values take effect.
    for (const key of Array.from(nextDelete)) {
      if (canonicalKeys.has(key)) {
        nextDelete.delete(key)
      }
    }
  } else {
    for (const key of PROXY_ENV_KEYS) {
      delete nextEnv[key]
      nextDelete.delete(key)
    }
  }
  // Never inherit shell NO_PROXY when an account proxy is bound: only loopback + explicit rules.
  const noProxy = [...new Set([...ANTIGRAVITY_LOOPBACK_NO_PROXY, ...proxy.bypassRules])].join(',')
  Object.assign(nextEnv, {
    HTTP_PROXY: checked.value,
    http_proxy: checked.value,
    HTTPS_PROXY: checked.value,
    https_proxy: checked.value,
    ALL_PROXY: checked.value,
    all_proxy: checked.value,
    NO_PROXY: noProxy,
    no_proxy: noProxy
  })
  return { env: nextEnv, envToDelete: [...nextDelete] }
}

/** Mutates a PTY host env object in-place with a bound account proxy. */
export function applyAntigravityAccountProxyEnvInPlace(
  targetEnv: Record<string, string>,
  proxy: ResolvedAntigravityAccountProxy,
  platform: NodeJS.Platform = process.platform
): void {
  const proxied = applyAntigravityAccountProxyEnv(targetEnv, [], proxy, platform)
  for (const key of Object.keys(targetEnv)) {
    if (!(key in proxied.env)) {
      delete targetEnv[key]
    }
  }
  Object.assign(targetEnv, proxied.env)
}
