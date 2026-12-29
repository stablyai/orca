import {
  DEFAULT_EXTERNAL_USAGE_CACHE_TTL_SECONDS,
  EXTERNAL_USAGE_PROVIDERS,
  SYSTEM_DEFAULT_USAGE_ACCOUNT_KEY,
  hasAnyExternalUsageSource,
  normalizeExternalUsageCacheTtl,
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

/** What the user typed; parsed only on test or save so partial input (a trailing space, an open quote) survives. */
export type ExternalCommandText = {
  command: string
  argsText: string
  cacheTtlText: string
}

export type ExternalCommandTextByProvider = Record<ExternalUsageProvider, ExternalCommandText>

/**
 * Splits shell-like text into argv values. Quotes are literal (no escapes) and adjacent quoted
 * parts join, so Windows paths keep their backslashes and `''` yields an empty argument.
 * @example splitCommandArgs(`usage --path 'C:\\Program Files\\x'`) // ['usage', '--path', 'C:\\Program Files\\x']
 */
export function splitCommandArgs(raw: string): string[] {
  const tokens: string[] = []
  let current = ''
  let inToken = false
  let quote: '"' | "'" | null = null
  for (const ch of raw) {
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
      inToken = true
      continue
    }
    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(current)
      }
      current = ''
      inToken = false
      continue
    }
    current += ch
    inToken = true
  }
  if (inToken) {
    tokens.push(current)
  }
  return tokens
}

function quoteCommandArg(arg: string): string {
  if (/^[^\s'"]+$/.test(arg)) {
    return arg
  }
  if (!arg.includes("'")) {
    return `'${arg}'`
  }
  if (!arg.includes('"')) {
    return `"${arg}"`
  }
  // Both quote kinds: single-quote each run and double-quote each apostrophe between them.
  return arg
    .split("'")
    .map((part) => `'${part}'`)
    .join(`"'"`)
}

/** Inverse of `splitCommandArgs`: `splitCommandArgs(formatCommandArgs(args))` equals `args`. */
export function formatCommandArgs(args?: readonly string[]): string {
  return (args ?? []).map(quoteCommandArg).join(' ')
}

export function toExternalCommandText(config?: ExternalUsageCommandConfig): ExternalCommandText {
  return {
    command: config?.command ?? '',
    argsText: formatCommandArgs(config?.args),
    cacheTtlText: String(config?.cacheTtlSeconds ?? DEFAULT_EXTERNAL_USAGE_CACHE_TTL_SECONDS)
  }
}

export function toExternalCommandTextByProvider(
  settings: ExternalUsageSourcesSettings
): ExternalCommandTextByProvider {
  return {
    claude: toExternalCommandText(settings.claude?.external),
    codex: toExternalCommandText(settings.codex?.external),
    antigravity: toExternalCommandText(settings.antigravity?.external)
  }
}

function parseCacheTtlSeconds(text: string): number {
  return (
    normalizeExternalUsageCacheTtl(Number.parseInt(text, 10)) ??
    DEFAULT_EXTERNAL_USAGE_CACHE_TTL_SECONDS
  )
}

/** Parses the typed fields over the saved command, keeping what the form does not edit (account selector). */
export function buildDraftCommandConfig(
  base: ExternalUsageCommandConfig | undefined,
  text: ExternalCommandText,
  provider: ExternalUsageProvider
): ExternalUsageCommandConfig {
  return {
    ...base,
    command: text.command.trim(),
    args: splitCommandArgs(text.argsText),
    format: base?.format ?? 'orca-v1',
    cacheTtlSeconds: parseCacheTtlSeconds(text.cacheTtlText),
    ...(provider !== 'claude' ? { fallbackToNative: base?.fallbackToNative === true } : {})
  }
}

/** The settings to save: every provider with a setting or a typed command gets its parsed command. */
export function applyExternalCommandTexts(
  settings: ExternalUsageSourcesSettings,
  texts: ExternalCommandTextByProvider
): ExternalUsageSourcesSettings {
  const next: ExternalUsageSourcesSettings = { ...settings }
  for (const provider of EXTERNAL_USAGE_PROVIDERS) {
    const setting = settings[provider]
    if (!setting?.external && !texts[provider].command.trim()) {
      continue
    }
    const base: ProviderUsageSourceSetting = setting ?? { mode: 'native' }
    next[provider] = {
      ...base,
      external: buildDraftCommandConfig(base.external, texts[provider], provider)
    }
  }
  return next
}

export function updateProviderSetting(
  current: ExternalUsageSourcesSettings,
  provider: ExternalUsageProvider,
  patch: ProviderUsageSourceSetting
): ExternalUsageSourcesSettings {
  return { ...current, [provider]: patch }
}

/** Format and fallback are choices, not typed text, so they go straight into the draft command. */
export function updateExternalCommandOptions(
  current: ExternalUsageSourcesSettings,
  provider: ExternalUsageProvider,
  patch: Pick<ExternalUsageCommandConfig, 'format' | 'fallbackToNative'>
): ExternalUsageSourcesSettings {
  const setting = current[provider] ?? { mode: 'native' }
  return updateProviderSetting(current, provider, {
    ...setting,
    external: { ...(setting.external ?? { command: '' }), ...patch }
  })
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
      accounts: Object.keys(nextAccounts).length > 0 ? nextAccounts : undefined
    }
  }
}

export function hasExternalAccountOverride(setting: ProviderUsageSourceSetting): boolean {
  return Object.values(setting.accounts ?? {}).some((override) => override.mode === 'external')
}

/** True when the provider or one of its accounts selects External but no command would run for it. */
export function lacksExternalCommand(setting: ProviderUsageSourceSetting | undefined): boolean {
  if (!setting) {
    return false
  }
  const providerCommand = setting.external?.command.trim() ?? ''
  if (setting.mode === 'external' && !providerCommand) {
    return true
  }
  return Object.values(setting.accounts ?? {}).some(
    (override) =>
      override.mode === 'external' && !override.external?.command?.trim() && !providerCommand
  )
}

/** Counts providers using any external source, including ones whose default stays native. */
export function countExternalProviders(settings?: ExternalUsageSourcesSettings): number {
  return EXTERNAL_USAGE_PROVIDERS.filter((provider) =>
    hasAnyExternalUsageSource(settings, provider)
  ).length
}
