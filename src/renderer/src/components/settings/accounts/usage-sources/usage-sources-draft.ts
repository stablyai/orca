import {
  DEFAULT_EXTERNAL_USAGE_CACHE_TTL_SECONDS,
  SYSTEM_DEFAULT_USAGE_ACCOUNT_KEY,
  type AccountUsageSourceOverride,
  type ExternalUsageCommandConfig,
  type ExternalUsageOutputFormat,
  type ExternalUsageProvider,
  type ExternalUsageSourcesSettings,
  type ProviderUsageSourceSetting
} from '#shared/agent-usage/rate-limits/external-usage-source-types'

export const USAGE_FORMAT_PRESETS: Record<
  ExternalUsageOutputFormat,
  { command: string; args: string }
> = {
  'orca-v1': {
    command: '',
    args: ''
  },
  'ai-usagebar': {
    command: 'ai-usagebar',
    args: 'usage --json'
  }
}

export function splitCommandArgs(raw: string): string[] {
  const tokens: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!
    if (quote) {
      if (ch === quote) {
        quote = null
      } else {
        current += ch
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current)
        current = ''
      }
      continue
    }
    current += ch
  }
  if (current.length > 0) {
    tokens.push(current)
  }
  return tokens
}

export function formatCommandArgs(args?: readonly string[]): string {
  if (!args || args.length === 0) {
    return ''
  }
  return args.map((arg) => (/\s/.test(arg) ? JSON.stringify(arg) : arg)).join(' ')
}

export function buildDraftCommandConfig(input: {
  command: string
  argsText: string
  format: ExternalUsageOutputFormat
  cacheTtlText: string
  fallbackToNative: boolean
  provider: ExternalUsageProvider
}): ExternalUsageCommandConfig {
  const parsedTtl = Number.parseInt(input.cacheTtlText, 10)
  const cacheTtlSeconds = Number.isFinite(parsedTtl)
    ? Math.min(600, Math.max(10, parsedTtl))
    : DEFAULT_EXTERNAL_USAGE_CACHE_TTL_SECONDS
  const args = splitCommandArgs(input.argsText)
  return {
    command: input.command.trim(),
    ...(args.length > 0 ? { args } : {}),
    format: input.format,
    cacheTtlSeconds,
    ...(input.provider !== 'claude' ? { fallbackToNative: input.fallbackToNative } : {})
  }
}

export function updateProviderSetting(
  current: ExternalUsageSourcesSettings,
  provider: ExternalUsageProvider,
  patch: ProviderUsageSourceSetting
): ExternalUsageSourcesSettings {
  return { ...current, [provider]: patch }
}

export function updateAccountOverride(
  current: ExternalUsageSourcesSettings,
  provider: ExternalUsageProvider,
  accountId: string | null,
  override: AccountUsageSourceOverride | null
): ExternalUsageSourcesSettings {
  const key = accountId ?? SYSTEM_DEFAULT_USAGE_ACCOUNT_KEY
  const existing = current[provider] ?? { mode: 'native' }
  const nextAccounts = { ...existing.accounts }
  if (!override) {
    delete nextAccounts[key]
  } else {
    nextAccounts[key] = override
  }
  return {
    ...current,
    [provider]: {
      ...existing,
      ...(Object.keys(nextAccounts).length > 0
        ? { accounts: nextAccounts }
        : { accounts: undefined })
    }
  }
}

export function countExternalProviders(settings?: ExternalUsageSourcesSettings): number {
  if (!settings) {
    return 0
  }
  return (['claude', 'codex', 'antigravity'] as const).filter(
    (p) => settings[p]?.mode === 'external'
  ).length
}
