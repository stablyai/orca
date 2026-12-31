import { isPlainRecord } from '../../validation/plain-record'
import { readEnvironmentVariable } from '../../shell/launch/environment-overlay'
import {
  OPENCODE_ACCOUNT_FOLDERS_ENV,
  removeOpenCodeAccountFolders,
  userOpenCodeConfigPath
} from './opencode-account-folders-environment'

type OriginalManagedDataAccountEnv = {
  XDG_DATA_HOME: string | null
  XDG_STATE_HOME: string | null
  XDG_CONFIG_HOME?: string | null
  OPENCODE_AUTH_CONTENT: string | null
  OPENCODE_DB: string | null
  TBH_CREDENTIAL_BACKEND?: string | null
  META_API_KEY?: string | null
  inlineAuthReference?: string
}

// Preserve z.uuid() semantics for previously captured auth references.
const UUID_RE =
  /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

function isOptionalNullableString(value: unknown): value is string | null | undefined {
  return value === undefined || isNullableString(value)
}

function parseOriginalEnvironment(value: unknown): OriginalManagedDataAccountEnv | undefined {
  if (!isPlainRecord(value)) {
    return undefined
  }
  const record = value
  if (
    !isNullableString(record.XDG_DATA_HOME) ||
    !isNullableString(record.XDG_STATE_HOME) ||
    !isOptionalNullableString(record.XDG_CONFIG_HOME) ||
    !isNullableString(record.OPENCODE_AUTH_CONTENT) ||
    !isNullableString(record.OPENCODE_DB) ||
    !isOptionalNullableString(record.TBH_CREDENTIAL_BACKEND) ||
    !isOptionalNullableString(record.META_API_KEY)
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
    ...(record.XDG_CONFIG_HOME !== undefined ? { XDG_CONFIG_HOME: record.XDG_CONFIG_HOME } : {}),
    OPENCODE_AUTH_CONTENT: record.OPENCODE_AUTH_CONTENT,
    OPENCODE_DB: record.OPENCODE_DB,
    ...(record.TBH_CREDENTIAL_BACKEND !== undefined
      ? { TBH_CREDENTIAL_BACKEND: record.TBH_CREDENTIAL_BACKEND }
      : {}),
    ...(record.META_API_KEY !== undefined ? { META_API_KEY: record.META_API_KEY } : {}),
    ...(ref !== undefined ? { inlineAuthReference: ref } : {})
  }
}
const ORIGINAL_ENV = 'ORCA_DATA_ACCOUNT_ORIGINAL_ENV'
export const MANAGED_DATA_ACCOUNT_BASELINE_ENV_KEYS = [
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'XDG_CONFIG_HOME',
  'OPENCODE_AUTH_CONTENT',
  'OPENCODE_DB',
  'TBH_CREDENTIAL_BACKEND',
  'META_API_KEY'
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
    META_API_KEY: environment.META_API_KEY === '' ? '' : null,
    ...(inlineAuthReference ? { inlineAuthReference } : {})
  })
}

/** A project's variables merge after the account is chosen; where the user set none, they count as theirs. */
export function addProjectEnvToOpenCodeAccount(
  environment: Record<string, string>,
  projectEnv: Readonly<Record<string, string>>
): void {
  const folders = removeOpenCodeAccountFolders(environment)
  if (!folders || userOpenCodeConfigPath(projectEnv)) {
    return
  }
  const original = JSON.parse(environment[ORIGINAL_ENV] ?? '{}')
  for (const [name, field] of [
    ['XDG_DATA_HOME', 'userDataHome'],
    ['XDG_STATE_HOME', 'userStateHome'],
    ['OPENCODE_DB', 'userDatabase']
  ] as const) {
    const value = readEnvironmentVariable(projectEnv, name) ?? null
    folders[field] ??= value
    original[name] ??= value
  }
  environment.OPENCODE_CONFIG = folders.configPath
  environment[OPENCODE_ACCOUNT_FOLDERS_ENV] = JSON.stringify(folders)
  if (environment[ORIGINAL_ENV]) {
    environment[ORIGINAL_ENV] = JSON.stringify(original)
  }
}

export function restoreManagedDataAccountEnvironment(
  environment: Record<string, string | undefined>,
  restoreOriginal = true,
  resolveInlineAuth?: (reference: string) => string | undefined
): void {
  const folders = removeOpenCodeAccountFolders(environment)
  // OpenCode's plugin may have put the folders back, so the checks below no longer see the account's.
  if (folders && environment.OPENCODE_DB === 'opencode.db') {
    delete environment.OPENCODE_DB
    if (restoreOriginal && folders.userDatabase !== null) {
      environment.OPENCODE_DB = folders.userDatabase
    }
  }
  const provider = environment.ORCA_DATA_ACCOUNT_PROVIDER
  const dataHome = environment.ORCA_DATA_ACCOUNT_DATA_HOME
  if (!dataHome) {
    // A System-store resume marks only the provider.
    if (provider === 'opencode' || provider === 'muse') {
      delete environment.ORCA_DATA_ACCOUNT_PROVIDER
    }
    delete environment.ORCA_DATA_ACCOUNT_CONFIG_HOME
    return
  }
  if (
    provider !== undefined &&
    provider !== 'opencode' &&
    provider !== 'devin' &&
    provider !== 'muse'
  ) {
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
  const ownsMuse =
    provider === 'muse' &&
    environment.XDG_DATA_HOME === dataHome &&
    environment.ORCA_DATA_ACCOUNT_CONFIG_HOME !== undefined &&
    environment.XDG_CONFIG_HOME === environment.ORCA_DATA_ACCOUNT_CONFIG_HOME
  const inlineOpenCodeAuth =
    ownsOpenCode && environment.OPENCODE_AUTH_CONTENT === '' && original?.inlineAuthReference
      ? resolveInlineAuth?.(original.inlineAuthReference)
      : original?.OPENCODE_AUTH_CONTENT
  const inlineMetaKey =
    ownsMuse && environment.META_API_KEY === '' && original?.inlineAuthReference
      ? resolveInlineAuth?.(original.inlineAuthReference)
      : original?.META_API_KEY
  function restore(
    key: (typeof MANAGED_DATA_ACCOUNT_BASELINE_ENV_KEYS)[number],
    ownedValue: string | undefined
  ): void {
    if (ownedValue === undefined || environment[key] !== ownedValue) {
      return
    }
    const value =
      key === 'OPENCODE_AUTH_CONTENT'
        ? inlineOpenCodeAuth
        : key === 'META_API_KEY'
          ? inlineMetaKey
          : original?.[key]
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
  if (ownsMuse) {
    restore('XDG_CONFIG_HOME', environment.ORCA_DATA_ACCOUNT_CONFIG_HOME)
    restore('TBH_CREDENTIAL_BACKEND', 'file')
    restore('META_API_KEY', '')
  }
  delete environment.ORCA_DATA_ACCOUNT_DATA_HOME
  delete environment.ORCA_DATA_ACCOUNT_STATE_HOME
  delete environment.ORCA_DATA_ACCOUNT_CONFIG_HOME
  delete environment.ORCA_DATA_ACCOUNT_PROVIDER
  delete environment[ORIGINAL_ENV]
}
