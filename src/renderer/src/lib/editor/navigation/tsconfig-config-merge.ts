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
  extended: readonly TsconfigPathsConfig[],
  referenced: readonly TsconfigPathsConfig[]
): TsconfigPathsConfig {
  const mergedRules: TsconfigPathRule[] = [...primary.rules]
  const ruleKey = (rule: TsconfigPathRule): string =>
    `${rule.prefix}*${rule.suffix}:${rule.hasWildcard}`
  const seenPattern = new Set(primary.rules.map(ruleKey))
  let { baseUrl, hasExplicitBaseUrl } = primary

  for (const extra of [...extended, ...referenced]) {
    if (!hasExplicitBaseUrl && extra.hasExplicitBaseUrl) {
      baseUrl = extra.baseUrl
      hasExplicitBaseUrl = true
    }
    for (const rule of extra.rules) {
      if (mergedRules.length >= MAX_RULES) {
        break
      }
      const key = ruleKey(rule)
      if (!seenPattern.has(key)) {
        seenPattern.add(key)
        mergedRules.push(rule)
      }
    }
  }
  sortTsconfigRules(mergedRules)
  // Referenced projects have their own output; among `extends`, the last entry wins.
  const emitDirs = [...extended, primary].reduce(
    (dirs, config) => ({ ...dirs, ...config.emitDirs }),
    {}
  )
  return { baseUrl, hasExplicitBaseUrl, rules: mergedRules, emitDirs }
}
