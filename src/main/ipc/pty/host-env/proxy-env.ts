import {
  buildConfiguredProxyEnv,
  PROXY_ENVIRONMENT_KEYS,
  type NetworkProxySettings
} from '../../../../shared/network/network-proxy'

const PROXY_UPPER_KEYS = new Set(PROXY_ENVIRONMENT_KEYS.map((key) => key.toUpperCase()))

/** Applies global proxy settings while letting explicit launch proxy vars win over both global and opposite-case inherited spellings. */
export function applyPtyConfiguredProxyEnv(
  baseEnv: Record<string, string>,
  networkProxySettings: NetworkProxySettings | undefined,
  explicitEnv?: Readonly<Record<string, string>>
): void {
  const configured = buildConfiguredProxyEnv(networkProxySettings)
  if (!explicitEnv) {
    Object.assign(baseEnv, configured)
    return
  }
  const explicitProxyUpper = new Set(
    Object.entries(explicitEnv)
      .filter(([key, value]) => value !== undefined && PROXY_UPPER_KEYS.has(key.toUpperCase()))
      .map(([key]) => key.toUpperCase())
  )
  if (explicitProxyUpper.size > 0) {
    // Drop inherited opposite-case spellings (e.g. shell `https_proxy` under explicit `HTTPS_PROXY`), leaving other schemes intact.
    for (const existing of Object.keys(baseEnv)) {
      if (explicitProxyUpper.has(existing.toUpperCase()) && !Object.hasOwn(explicitEnv, existing)) {
        delete baseEnv[existing]
      }
    }
  }
  for (const [key, value] of Object.entries(configured)) {
    if (!explicitProxyUpper.has(key.toUpperCase())) {
      baseEnv[key] = value
    }
  }
}

/** Opposite-case spellings of proxy keys present in `env`, so daemon/local spawns drop inherited shell aliases without touching other schemes. */
export function oppositeCaseProxyEnvKeysToDelete(
  env: Readonly<Record<string, string>> | undefined,
  excludedKeys: readonly string[] = [],
  inheritedEnv: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform
): string[] {
  if (!env) {
    return []
  }
  const excluded = new Set(excludedKeys)
  const presentProxyUpper = new Set(
    Object.entries(env)
      .filter(
        ([key, value]) =>
          value !== undefined && !excluded.has(key) && PROXY_UPPER_KEYS.has(key.toUpperCase())
      )
      .map(([key]) => key.toUpperCase())
  )
  if (presentProxyUpper.size === 0) {
    return []
  }
  const deletions = new Set<string>()
  for (const key of PROXY_ENVIRONMENT_KEYS) {
    if (presentProxyUpper.has(key.toUpperCase()) && !Object.hasOwn(env, key)) {
      deletions.add(key)
    }
  }
  if (platform === 'win32') {
    for (const key of Object.keys(inheritedEnv)) {
      if (presentProxyUpper.has(key.toUpperCase()) && !Object.hasOwn(env, key)) {
        deletions.add(key)
      }
    }
  }
  return [...deletions]
}
