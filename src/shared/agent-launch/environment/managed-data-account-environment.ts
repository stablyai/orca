type ManagedDataAccountOriginalEnvironment = {
  XDG_DATA_HOME: string | null
  XDG_STATE_HOME: string | null
  OPENCODE_AUTH_CONTENT: string | null
  OPENCODE_DB: string | null
  inlineAuthReference?: string
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStringOrNull(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

function parseOriginalEnvironment(value: unknown): ManagedDataAccountOriginalEnvironment | null {
  if (!isRecord(value)) {
    return null
  }
  const { XDG_DATA_HOME, XDG_STATE_HOME, OPENCODE_AUTH_CONTENT, OPENCODE_DB, inlineAuthReference } =
    value
  if (
    !isStringOrNull(XDG_DATA_HOME) ||
    !isStringOrNull(XDG_STATE_HOME) ||
    !isStringOrNull(OPENCODE_AUTH_CONTENT) ||
    !isStringOrNull(OPENCODE_DB)
  ) {
    return null
  }
  if (
    inlineAuthReference !== undefined &&
    (typeof inlineAuthReference !== 'string' || !UUID_PATTERN.test(inlineAuthReference))
  ) {
    return null
  }
  return {
    XDG_DATA_HOME,
    XDG_STATE_HOME,
    OPENCODE_AUTH_CONTENT,
    OPENCODE_DB,
    ...(inlineAuthReference !== undefined ? { inlineAuthReference } : {})
  }
}
const ORIGINAL_ENV = 'ORCA_DATA_ACCOUNT_ORIGINAL_ENV'
export const MANAGED_DATA_ACCOUNT_BASELINE_ENV_KEYS = [
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'OPENCODE_AUTH_CONTENT',
  'OPENCODE_DB'
] as const

export function captureManagedDataAccountOriginalEnvironment(
  environment: Record<string, string>,
  inlineAuthReference?: string
): void {
  environment[ORIGINAL_ENV] = JSON.stringify({
    ...Object.fromEntries(
      MANAGED_DATA_ACCOUNT_BASELINE_ENV_KEYS.map((key) => [key, environment[key] ?? null])
    ),
    OPENCODE_AUTH_CONTENT: environment.OPENCODE_AUTH_CONTENT === '' ? '' : null,
    ...(inlineAuthReference ? { inlineAuthReference } : {})
  })
}

export function restoreManagedDataAccountEnvironment(
  environment: Record<string, string | undefined>,
  restoreOriginal = true,
  resolveInlineAuth?: (reference: string) => string | undefined
): void {
  const provider = environment.ORCA_DATA_ACCOUNT_PROVIDER
  const dataHome = environment.ORCA_DATA_ACCOUNT_DATA_HOME
  if (!dataHome) {
    // A System-store resume marks only the provider.
    if (provider === 'opencode') {
      delete environment.ORCA_DATA_ACCOUNT_PROVIDER
    }
    return
  }
  if (provider !== undefined && provider !== 'opencode' && provider !== 'devin') {
    return
  }
  let original: ManagedDataAccountOriginalEnvironment | undefined
  try {
    const parsed = parseOriginalEnvironment(JSON.parse(environment[ORIGINAL_ENV] ?? 'null'))
    if (restoreOriginal && parsed) {
      original = parsed
    }
  } catch {
    // Older panes have no baseline snapshot; strip only their owned overrides.
  }
  const ownsOpenCode =
    provider === 'opencode' &&
    environment.XDG_DATA_HOME === dataHome &&
    environment.ORCA_DATA_ACCOUNT_STATE_HOME !== undefined &&
    environment.XDG_STATE_HOME === environment.ORCA_DATA_ACCOUNT_STATE_HOME
  const inlineAuth =
    ownsOpenCode && environment.OPENCODE_AUTH_CONTENT === '' && original?.inlineAuthReference
      ? resolveInlineAuth?.(original.inlineAuthReference)
      : original?.OPENCODE_AUTH_CONTENT
  function restore(
    key: (typeof MANAGED_DATA_ACCOUNT_BASELINE_ENV_KEYS)[number],
    ownedValue: string | undefined
  ): void {
    if (ownedValue === undefined || environment[key] !== ownedValue) {
      return
    }
    const value = key === 'OPENCODE_AUTH_CONTENT' ? inlineAuth : original?.[key]
    if (typeof value === 'string') {
      environment[key] = value
    } else {
      delete environment[key]
    }
  }
  restore('XDG_DATA_HOME', dataHome)
  restore('XDG_STATE_HOME', environment.ORCA_DATA_ACCOUNT_STATE_HOME)
  if (ownsOpenCode) {
    restore('OPENCODE_AUTH_CONTENT', '')
    restore('OPENCODE_DB', 'opencode.db')
  }
  delete environment.ORCA_DATA_ACCOUNT_DATA_HOME
  delete environment.ORCA_DATA_ACCOUNT_STATE_HOME
  delete environment.ORCA_DATA_ACCOUNT_PROVIDER
  delete environment[ORIGINAL_ENV]
}
