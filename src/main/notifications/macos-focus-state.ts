import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

export type MacosFocusStorePaths = {
  assertions: string
  modeConfigurations: string
  secureModeConfigurations: string
}

// Why: macOS has no public Focus API; the Focus daemon persists live assertions and app lists here.
export function defaultMacosFocusStorePaths(): MacosFocusStorePaths {
  const directory = join(homedir(), 'Library', 'DoNotDisturb', 'DB')
  return {
    assertions: join(directory, 'Assertions.json'),
    modeConfigurations: join(directory, 'ModeConfigurations.json'),
    secureModeConfigurations: join(directory, 'ModeConfigurationsSecure.json')
  }
}

// applicationConfigurationType for "Allow some apps" and "Silence some apps";
// minimumBreakthroughUrgency for "all notifications".
const ALLOW_LIST_CONFIGURATION = 0
const SILENCE_LIST_CONFIGURATION = 1
const BREAKS_THROUGH_ALL = 2

/**
 * True when a live Focus may silence `bundleId`. An unreadable assertion store fails open; otherwise
 * it unmutes only when every live Focus allows the app for all notifications or does not silence it.
 */
export async function isAppSilencedByMacosFocus(
  bundleId: string,
  paths: MacosFocusStorePaths = defaultMacosFocusStorePaths(),
  platform: NodeJS.Platform = process.platform
): Promise<boolean> {
  if (platform !== 'darwin') {
    return false
  }
  const activeModeIds = await readActiveModeIds(paths.assertions)
  if (activeModeIds.length === 0) {
    return false
  }
  const [modes, secureModes] = await Promise.all([
    readModeTables(paths.modeConfigurations, 'modeConfigurations'),
    readModeTables(paths.secureModeConfigurations, 'secureModeConfigurations')
  ])
  return !activeModeIds.every(
    (modeId) =>
      typeof modeId === 'string' && modeLetsAppThrough(modes, secureModes, modeId, bundleId)
  )
}

function modeLetsAppThrough(
  modes: unknown[],
  secureModes: unknown[],
  modeId: string,
  bundleId: string
): boolean {
  if (everyDefinition(modes, modeId, (mode) => hasListType(mode, ALLOW_LIST_CONFIGURATION))) {
    return everyDefinition(secureModes, modeId, (secure) => allowsForAll(secure, bundleId))
  }
  return (
    everyDefinition(
      modes,
      modeId,
      (mode) => hasListType(mode, SILENCE_LIST_CONFIGURATION) && !silencesIntelligently(mode)
    ) && everyDefinition(secureModes, modeId, (secure) => doesNotSilence(secure, bundleId))
  )
}

function hasListType(mode: unknown, listType: number): boolean {
  return readField(readField(mode, 'configuration'), 'applicationConfigurationType') === listType
}

function allowsForAll(secureMode: unknown, bundleId: string): boolean {
  const allowed = readField(readField(secureMode, 'secureConfiguration'), 'allowedApplications')
  return (
    readField(readField(allowed, bundleId), 'minimumBreakthroughUrgency') === BREAKS_THROUGH_ALL
  )
}

// Why: Intelligent Breakthrough & Silencing may silence apps a silence list leaves out. The OS
// resolves 0 (default) to 1 (disabled); 2 is enabled and anything unknown keeps muting.
function silencesIntelligently(mode: unknown): boolean {
  const setting = readField(readField(mode, 'configuration'), 'allowIntelligentManagement')
  return setting !== undefined && setting !== 0 && setting !== 1
}

// Why: an entry without a readable bundleID might be this app, so it keeps muting.
function doesNotSilence(secureMode: unknown, bundleId: string): boolean {
  const silenced = readField(readField(secureMode, 'secureConfiguration'), 'silencedApplications')
  return (
    Array.isArray(silenced) &&
    silenced.every((entry) => {
      const silencedId = readField(entry, 'bundleID')
      return typeof silencedId === 'string' && silencedId !== bundleId
    })
  )
}

// Why: turning Focus off records a store-wide "any" invalidation request; the timestamp of the
// latest one ends every assertion started before it.
function latestFocusOffRequest(entries: unknown[]): number {
  let latest = -Infinity
  for (const entry of entries) {
    const requests = readField(entry, 'storeInvalidationRequestRecords')
    if (!Array.isArray(requests)) {
      continue
    }
    for (const request of requests) {
      const type = readField(
        readField(request, 'invalidationRequestPredicate'),
        'invalidationPredicateType'
      )
      const at = readField(request, 'invalidationRequestDateTimestamp')
      if (type === 'any' && typeof at === 'number' && at > latest) {
        latest = at
      }
    }
  }
  return latest
}

async function readActiveModeIds(assertionsPath: string): Promise<unknown[]> {
  const entries = await readStoreEntries(assertionsPath)
  const endedAt = latestFocusOffRequest(entries)
  return entries.flatMap((entry) => {
    const records = readField(entry, 'storeAssertionRecords')
    if (!Array.isArray(records)) {
      return []
    }
    return (
      records
        // Why: macOS normally removes the assertions a focus-off ends; a leftover one started
        // before that moment, while an assertion kept at the same moment (a Focus swap) counts.
        .filter((record) => {
          const start = readField(record, 'assertionStartDateTimestamp')
          return typeof start !== 'number' || start >= endedAt
        })
        .map((record) =>
          readField(readField(record, 'assertionDetails'), 'assertionDetailsModeIdentifier')
        )
    )
  })
}

async function readModeTables(path: string, section: string): Promise<unknown[]> {
  return (await readStoreEntries(path)).map((entry) => readField(entry, section))
}

async function readStoreEntries(path: string): Promise<unknown[]> {
  try {
    const entries = readField(JSON.parse(await readFile(path, 'utf8')), 'data')
    return Array.isArray(entries) ? entries : []
  } catch {
    return []
  }
}

// Why: a mode that is missing, or defined more than once with any disagreement, keeps muting.
function everyDefinition(
  tables: unknown[],
  modeId: string,
  allows: (definition: unknown) => boolean
): boolean {
  const definitions = tables
    .map((table) => readField(table, modeId))
    .filter((definition) => definition !== undefined)
  return definitions.length > 0 && definitions.every(allows)
}

function readField(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null && key in value
    ? Object.getOwnPropertyDescriptor(value, key)?.value
    : undefined
}
