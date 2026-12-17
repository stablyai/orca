import type { ShadowedTsconfigRule } from './tsconfig-importer-rules'
import type { TsconfigPathRule, TsconfigPathsConfig } from './tsconfig-paths-resolver'

export const MAX_RULES = 128

export function sortTsconfigRules(rules: TsconfigPathRule[]): void {
  // TypeScript matches longest literal prefix first, with exact matches before wildcards.
  rules.sort((a, b) =>
    a.hasWildcard !== b.hasWildcard ? (a.hasWildcard ? 1 : -1) : b.prefix.length - a.prefix.length
  )
}

export function mergeTsconfigConfigs(
  primary: TsconfigPathsConfig,
  secondary: readonly TsconfigPathsConfig[]
): TsconfigPathsConfig {
  const mergedRules: TsconfigPathRule[] = [...primary.rules]
  const shadowedRules: ShadowedTsconfigRule[] = [...(primary.shadowedRules ?? [])]
  const ruleKey = (rule: TsconfigPathRule): string =>
    `${rule.prefix}*${rule.suffix}:${rule.hasWildcard}`
  const seenPattern = new Set(primary.rules.map(ruleKey))
  let { baseUrl, hasExplicitBaseUrl } = primary

  for (const extra of secondary) {
    if (!hasExplicitBaseUrl && extra.hasExplicitBaseUrl) {
      baseUrl = extra.baseUrl
      hasExplicitBaseUrl = true
    }
    for (const rule of extra.rules) {
      const key = ruleKey(rule)
      if (seenPattern.has(key)) {
        // Why: monorepo apps often each map the same alias (`@/*`) to their own `src`.
        if (extra.owner && shadowedRules.length < MAX_RULES) {
          shadowedRules.push({ rule, owner: extra.owner })
        }
      } else if (mergedRules.length < MAX_RULES) {
        seenPattern.add(key)
        mergedRules.push(rule)
      }
    }
  }
  sortTsconfigRules(mergedRules)
  return { baseUrl, hasExplicitBaseUrl, rules: mergedRules, shadowedRules }
}
