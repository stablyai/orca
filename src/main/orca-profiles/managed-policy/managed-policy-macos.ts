import { lstat } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { posix } from 'node:path'
import { runProcess } from '@orca/process-host'
import {
  parseRawManagedPolicy,
  type OrcaManagedPolicyLoadState
} from '../../../shared/orca-profiles/orca-managed-policy'

export const MACOS_MANAGED_PREFERENCES_BUNDLE_ID = 'com.stablyai.orca'
export const MACOS_MANAGED_PREFERENCES_DIR = '/Library/Managed Preferences'
export const DENIED_INSPECTION = 'Managed preferences file could not be inspected.'

// Bundle preferences keys CFPreferences can answer; matches the fields OrcaManagedPolicy reads.
const MACOS_MANAGED_POLICY_KEYS = [
  'requireSignIn',
  'allowedOrgIds',
  'ssoDomainHint',
  'offlineGraceHours',
  'disableTelemetry'
]

const OS_TOOL_TIMEOUT_MS = 4_000

// Answers both questions from cfprefsd instead of the Managed Preferences files, whose per-user
// folder is drwx------ root:wheel on some MDM-enrolled Macs, so lstat/plutil fail with EACCES.
// NSUserDefaults merges in values the user set under ~/Library/Preferences, so keep only keys
// CFPreferencesAppValueIsForced reports as managed -- otherwise a user's own scalar reads as
// policy, and their own `false` reads as absent, which lets a user relax a forced-off value.
// "--" separates our arguments from osascript's own options.
const JXA_MANAGED_VALUES_SCRIPT = `
ObjC.import('Foundation')

function convert(value) {
  var unwrapped = ObjC.unwrap(value)
  if (Array.isArray(unwrapped)) {
    var items = []
    for (var j = 0; j < value.count; j++) items.push(ObjC.unwrap(value.objectAtIndex(j)))
    return items
  }
  return unwrapped
}

// A deployed profile may spell a key in any casing (MDM payloads commonly use PascalCase) while
// CFPreferencesAppValueIsForced answers for one exact spelling at a time, so probe the lowercase
// and PascalCase spellings of every policy key.
function keySpellings(key) {
  if (key === 'allowedOrgIds') return [key, 'AllowedOrgIds', 'allowedOrgIDs', 'AllowedOrgIDs']
  return [key, key.charAt(0).toUpperCase() + key.slice(1)]
}

function run(argv) {
  var domain = argv[0]
  var keys = JSON.parse(argv[1])
  var store = $.NSUserDefaults.alloc.initWithSuiteName($(domain))
  var values = {}
  for (var i = 0; i < keys.length; i++) {
    var spellings = keySpellings(keys[i])
    for (var s = 0; s < spellings.length; s++) {
      var key = spellings[s]
      var forced = false
      try {
        forced = $.CFPreferencesAppValueIsForced($(key), $(domain)) === true
      } catch (e) {
        forced = false
      }
      if (!forced) continue
      var value = store.objectForKey($(key))
      if (value === null || value === undefined) continue
      values[key] = convert(value)
    }
  }
  return JSON.stringify(values)
}
`

/** Machine-level Managed Preferences take precedence over user-level Managed Preferences. */
export function getMacOsManagedPreferencesPaths(username: string | undefined): string[] {
  const plistName = `${MACOS_MANAGED_PREFERENCES_BUNDLE_ID}.plist`
  const paths = [posix.join(MACOS_MANAGED_PREFERENCES_DIR, plistName)]
  const cleanUser = username?.trim()
  if (cleanUser && !cleanUser.includes('/') && !cleanUser.includes('\\') && cleanUser !== '..') {
    paths.push(posix.join(MACOS_MANAGED_PREFERENCES_DIR, cleanUser, plistName))
  }
  return paths
}

function macOsPolicyError(error: string): OrcaManagedPolicyLoadState {
  return { status: 'invalid', source: 'macos-mdm', error }
}

function isMissingFileError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  )
}

function safeUsername(): string | undefined {
  try {
    return userInfo().username
  } catch {
    return undefined
  }
}

export type ForcedManagedValuesReader = () => Promise<Record<string, unknown> | null>

/** The managed domain's values as cfprefsd sees them, or null when it cannot answer. */
export async function readMacOsForcedManagedValues(
  read: ForcedManagedValuesReader = runJxaManagedValues
): Promise<Record<string, unknown> | null> {
  try {
    return await read()
  } catch {
    return null
  }
}

/**
 * Keeps only the forced values whose key names a policy field, matching casing the way the parser
 * does. A deployed profile that spells `RequireSignIn` still enforces sign-in when the plist is
 * unreadable, and ordinary user preferences still never become policy.
 */
export function selectForcedPolicyValues(forced: Record<string, unknown>): Record<string, unknown> {
  const allowed = new Set(MACOS_MANAGED_POLICY_KEYS.map((key) => key.toLowerCase()))
  const selected: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(forced)) {
    if (allowed.has(key.toLowerCase())) {
      selected[key] = value
    }
  }
  return selected
}

async function runJxaManagedValues(): Promise<Record<string, unknown> | null> {
  const result = await runProcess({
    program: '/usr/bin/osascript',
    args: [
      '-l',
      'JavaScript',
      '-e',
      JXA_MANAGED_VALUES_SCRIPT,
      '--',
      MACOS_MANAGED_PREFERENCES_BUNDLE_ID,
      JSON.stringify(MACOS_MANAGED_POLICY_KEYS)
    ],
    timeoutMs: OS_TOOL_TIMEOUT_MS
  })
  if (result.code !== 0 || result.timedOut) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(result.stdout)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null
    }
    return selectForcedPolicyValues(parsed as Record<string, unknown>)
  } catch {
    return null
  }
}

function inspectedFileIsTrusted(stats: {
  isFile(): boolean
  isSymbolicLink(): boolean
  uid: number
  mode: number
}): boolean {
  return stats.isFile() && !stats.isSymbolicLink() && stats.uid === 0 && (stats.mode & 0o022) === 0
}

async function readPlistPolicy(plistPath: string): Promise<OrcaManagedPolicyLoadState> {
  let stdout: string
  try {
    const result = await runProcess({
      program: '/usr/bin/plutil',
      args: ['-convert', 'json', '-o', '-', plistPath],
      timeoutMs: OS_TOOL_TIMEOUT_MS
    })
    if (result.code !== 0 || result.timedOut) {
      return macOsPolicyError('Could not parse macOS Managed Preferences plist.')
    }
    stdout = result.stdout
  } catch {
    return macOsPolicyError('Could not read macOS Managed Preferences plist.')
  }
  try {
    return parseRawManagedPolicy(JSON.parse(stdout), 'macos-mdm')
  } catch {
    return macOsPolicyError('Could not parse macOS Managed Preferences plist.')
  }
}

export async function readMacOsManagedPolicy(
  paths: readonly string[] = getMacOsManagedPreferencesPaths(safeUsername()),
  readForced: ForcedManagedValuesReader = runJxaManagedValues
): Promise<OrcaManagedPolicyLoadState> {
  for (const plistPath of paths) {
    let stats
    try {
      stats = await lstat(plistPath)
    } catch (error) {
      if (isMissingFileError(error)) {
        continue
      }
      return readMacOsManagedPolicyAfterDeniedInspection(readForced)
    }
    if (!inspectedFileIsTrusted(stats)) {
      return macOsPolicyError(
        'Managed preferences file must be a root-owned, non-writable regular file.'
      )
    }
    return readPlistPolicy(plistPath)
  }
  return { status: 'none' }
}

/**
 * An EACCES/EPERM on a Managed Preferences path only means this process cannot tell whether a
 * policy is deployed, so ask cfprefsd. No forced value means the directory holds no Orca policy
 * for this host: report none instead of blocking startup. When cfprefsd cannot answer, keep the
 * original fail-closed result.
 */
export async function readMacOsManagedPolicyAfterDeniedInspection(
  readForced: ForcedManagedValuesReader = runJxaManagedValues
): Promise<OrcaManagedPolicyLoadState> {
  const forced = await readMacOsForcedManagedValues(readForced)
  if (forced === null) {
    return macOsPolicyError(DENIED_INSPECTION)
  }
  if (Object.keys(forced).length > 0) {
    return parseRawManagedPolicy(forced, 'macos-mdm')
  }
  return { status: 'none' }
}
