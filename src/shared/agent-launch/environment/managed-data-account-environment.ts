type OriginalManagedDataAccountEnv = {
  XDG_DATA_HOME: string | null
  XDG_STATE_HOME: string | null
  OPENCODE_AUTH_CONTENT: string | null
  OPENCODE_DB: string | null
  APPDATA?: string | null
  DEVIN_SESSIONS_DIR?: string | null
  inlineAuthReference?: string
}

// Preserve z.uuid() semantics for previously captured auth references.
const UUID_RE =
  /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseOriginalEnvironment(value: unknown): OriginalManagedDataAccountEnv | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  const record = value
  if (
    !isNullableString(record.XDG_DATA_HOME) ||
    !isNullableString(record.XDG_STATE_HOME) ||
    !isNullableString(record.OPENCODE_AUTH_CONTENT) ||
    !isNullableString(record.OPENCODE_DB) ||
    (record.APPDATA !== undefined && !isNullableString(record.APPDATA)) ||
    (record.DEVIN_SESSIONS_DIR !== undefined && !isNullableString(record.DEVIN_SESSIONS_DIR))
  ) {
    return undefined
  }
  const ref = record.inlineAuthReference
  if (ref !== undefined && (typeof ref !== 'string' || !UUID_RE.test(ref))) {
    return undefined
  }
  return {
    XDG_DATA_HOME: record.XDG_DATA_HOME,
    XDG_STATE_HOME: record.XDG_STATE_HOME,
    OPENCODE_AUTH_CONTENT: record.OPENCODE_AUTH_CONTENT,
    OPENCODE_DB: record.OPENCODE_DB,
    ...(record.APPDATA !== undefined ? { APPDATA: record.APPDATA } : {}),
    ...(record.DEVIN_SESSIONS_DIR !== undefined
      ? { DEVIN_SESSIONS_DIR: record.DEVIN_SESSIONS_DIR }
      : {}),
    ...(ref !== undefined ? { inlineAuthReference: ref } : {})
  }
}
const ORIGINAL_ENV = 'ORCA_DATA_ACCOUNT_ORIGINAL_ENV'
export const MANAGED_DATA_ACCOUNT_BASELINE_ENV_KEYS = [
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'OPENCODE_AUTH_CONTENT',
  'OPENCODE_DB',
  'APPDATA',
  'DEVIN_SESSIONS_DIR'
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
  let original: OriginalManagedDataAccountEnv | undefined
  try {
    if (restoreOriginal) {
      original = parseOriginalEnvironment(JSON.parse(environment[ORIGINAL_ENV] ?? 'null'))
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
  if (provider === 'devin') {
    restore('APPDATA', dataHome)
    restore('DEVIN_SESSIONS_DIR', environment.ORCA_DATA_ACCOUNT_DEVIN_SESSIONS_DIR)
  }
  delete environment.ORCA_DATA_ACCOUNT_DATA_HOME
  delete environment.ORCA_DATA_ACCOUNT_STATE_HOME
  delete environment.ORCA_DATA_ACCOUNT_DEVIN_SESSIONS_DIR
  delete environment.ORCA_DATA_ACCOUNT_PROVIDER
  delete environment[ORIGINAL_ENV]
}
