import { agentHookMasterPatch } from '#shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { parseAgentHookAdmission } from '#shared/agent-hook-listener/configuration/agent-hook-consent'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { NEW_PROFILE_CHAT_UI_LAUNCH_TIP_AUDIENCE } from '#shared/feature-education/chat-ui-launch-tip-audience'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import { normalizeDisabledTuiAgents } from '#shared/agent-launch/catalog/tui-agent-selection'
import { profileStateJsonMatchesAcceptance } from '../documents/profile-state-documents'
import { parseProfileStateRoot } from '../documents/profile-state-document-validation'
import {
  openProfileStateDatabase,
  openProfileStateDatabaseReadOnly
} from '../database/profile-state-database'
import { withProfileStateReadSnapshot } from '../database/profile-state-read-snapshot'
import { readProfileStateJsonAcceptance } from '../legacy-json/profile-state-json-acceptance'
import { isSqliteAvailable as isProfileStateSqliteAvailable } from '../../../sqlite/sync-database'
import { readProfileStateDomainsWithRevisionFromDatabase } from '../documents/profile-state-domain-reader'
import { writeProfileStateDomains } from '../documents/profile-state-domain-writes'
import { assertProfileStateCanInitialize } from '../recovery/profile-state-recovery-required'
import { classifyProfileStateStorage } from '../database/profile-state-storage-classification'
import { migrateProfileStateToSqlite } from '../startup/profile-state-migration'
import { ensureProfileStateAuthorityMarker } from '../database/profile-state-authority-marker'
import {
  isTelemetryOnlyProfile,
  NEW_PROFILE_COHORT_SEEDS,
  NEW_PROFILE_UI_SEEDS,
  newOfflineProfileSeededState,
  ONE_SHOT_MIGRATION_MARKERS,
  seedTelemetryOnlyProfileJson,
  TELEMETRY_ONLY_PROFILE_COHORT_SEEDS
} from '../../loading-store/profile-loading/new-profile-cohort-seeds'
import { normalizeProxyBypassRules } from '#shared/network/network-proxy'
import { isReleaseChannel, type ReleaseChannel } from '#shared/updater/release-channel'
import { normalizeUpdateDelayDays } from '#shared/updater/update-delay'
import {
  decryptPersistedHttpProxyUrl,
  PROTECTED_SECRET_SLOT,
  ProtectedSecretPersistence
} from '../../../credentials/protected-secret-persistence'
import { isPlainRecord } from '#shared/validation/plain-record'
import { sanitizeStringRecord } from '#shared/settings/desktop-settings-value-checks'

export type ProfileStateOfflineLocation = {
  dataFile: string
  databaseFile: string
  profileId: string
}

export type AgentHookSettings = Pick<
  GlobalSettings,
  'agentStatusHooksEnabled' | 'disabledTuiAgents' | 'agentHookAdmission'
>

export type AgentHookSettingsUpdate = {
  settings: Pick<GlobalSettings, 'agentCmdOverrides' | 'disabledTuiAgents'>
  settingsPath: string
}

export type OfflineUpdaterSettings = {
  releaseChannelOverride: ReleaseChannel | null
  updateDelayDays: number
  httpProxyUrl: string
  httpProxyBypassRules: string
}

/** The file the reader below takes settings from. */
export function resolveAgentHookSettingsPath(location: ProfileStateOfflineLocation): string {
  const classification = classifyProfileStateStorage(location.dataFile, location.databaseFile)
  return classification === 'json-only' || classification === 'neither'
    ? location.dataFile
    : location.databaseFile
}

const OFFLINE_UPDATER_BUSY_TIMEOUT_MS = 100
const UNACCEPTED_LEGACY_JSON_ERROR =
  'Profile state has both JSON and SQLite storage without a matching acceptance marker'

/** JSON-only profiles must not create SQLite while reading settings. */
export function readAgentHookSettingsFromProfileState(
  location: ProfileStateOfflineLocation
): AgentHookSettings {
  const classification = classifyProfileStateStorage(location.dataFile, location.databaseFile)
  if (classification === 'json-only' || classification === 'neither') {
    assertProfileStateCanInitialize(location)
    return readAgentHookSettingsFromJson(location.dataFile)
  }

  const values = readOfflineSqliteDomains(location, ['settings'], {
    rawJson: readLegacyJsonForSqliteSync(location, classification),
    fastRead: false
  })
  return readAgentHookSettingsFromSettingsValue(values.get('settings'))
}

/** Read-only updater fields for a manual check before live backend settings arrive. */
export async function readOfflineUpdaterSettingsFromProfileState(
  location: ProfileStateOfflineLocation
): Promise<OfflineUpdaterSettings> {
  const classification = classifyProfileStateStorage(location.dataFile, location.databaseFile)
  let values: Record<string, unknown>
  if (classification === 'json-only' || classification === 'neither') {
    assertProfileStateCanInitialize(location)
    values =
      classification === 'json-only'
        ? parseProfileStateRoot(await readFile(location.dataFile, 'utf8'))
        : {}
  } else {
    const jsonHash = classification === 'both' ? await hashFileSha256(location.dataFile) : undefined
    values = Object.fromEntries(
      readOfflineSqliteDomains(location, ['settings', 'ui'], { jsonHash, fastRead: true })
    )
  }
  const settings = isPlainRecord(values.settings) ? values.settings : {}
  const ui = isPlainRecord(values.ui) ? values.ui : {}
  const rawHttpProxyUrl = typeof settings.httpProxyUrl === 'string' ? settings.httpProxyUrl : ''
  let httpProxyUrl = ''
  if (rawHttpProxyUrl) {
    const secrets = new ProtectedSecretPersistence()
    await secrets.unsealAhead([
      { slot: PROTECTED_SECRET_SLOT.httpProxyUrl, ciphertext: rawHttpProxyUrl }
    ])
    httpProxyUrl = decryptPersistedHttpProxyUrl(secrets, rawHttpProxyUrl).httpProxyUrl
  }
  return {
    releaseChannelOverride: isReleaseChannel(ui.releaseChannelOverride)
      ? ui.releaseChannelOverride
      : null,
    updateDelayDays: normalizeUpdateDelayDays(settings.updateDelayDays),
    httpProxyUrl,
    httpProxyBypassRules: normalizeProxyBypassRules(settings.httpProxyBypassRules)
  }
}

async function hashFileSha256(filePath: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk)
  }
  return hash.digest('hex')
}

function readOfflineSqliteDomains(
  location: ProfileStateOfflineLocation,
  domains: readonly string[],
  options: { rawJson?: string; jsonHash?: string; fastRead: boolean }
): ReadonlyMap<string, unknown> {
  assertSqliteCapability()
  const opened = openProfileStateDatabaseReadOnly(
    location.databaseFile,
    location.profileId,
    options.fastRead
      ? { verifyIntegrity: false, busyTimeoutMs: OFFLINE_UPDATER_BUSY_TIMEOUT_MS }
      : undefined
  )
  try {
    return withProfileStateReadSnapshot(opened.db, () => {
      if (
        options.rawJson !== undefined &&
        !profileStateJsonMatchesAcceptance(opened.db, options.rawJson)
      ) {
        throw new Error(UNACCEPTED_LEGACY_JSON_ERROR)
      }
      const marker =
        options.jsonHash !== undefined ? readProfileStateJsonAcceptance(opened.db) : undefined
      if (
        options.jsonHash !== undefined &&
        marker?.jsonHash !== options.jsonHash &&
        marker?.pending?.jsonHash !== options.jsonHash
      ) {
        throw new Error(UNACCEPTED_LEGACY_JSON_ERROR)
      }
      if (domains.length === 0) {
        return new Map()
      }
      const result = readProfileStateDomainsWithRevisionFromDatabase(opened.db, domains)
      if (result.kind === 'unreadable') {
        throw result.error
      }
      if (
        marker &&
        result.revision < (marker.pending?.acceptedRevision ?? marker.acceptedRevision)
      ) {
        throw new Error(UNACCEPTED_LEGACY_JSON_ERROR)
      }
      return result.values
    })
  } finally {
    opened.db.close()
  }
}

/** Caller retains maintenance ownership through import and fenced update. */
export function updateAgentHookSettingsFromProfileState(
  location: ProfileStateOfflineLocation,
  enabled: boolean
): AgentHookSettingsUpdate {
  const classification = classifyProfileStateStorage(location.dataFile, location.databaseFile)
  if (classification === 'json-only' || classification === 'neither') {
    assertProfileStateCanInitialize(location)
    assertOfflineProfileStateMutationRuntime()
    const rawJson =
      classification === 'json-only' ? readFileSync(location.dataFile, 'utf8') : undefined
    const migrated = migrateProfileStateToSqlite({
      ...location,
      expectedLegacyJson: rawJson,
      serializedState:
        rawJson === undefined
          ? JSON.stringify({
              ...newOfflineProfileSeededState(),
              chatUiLaunchTipAudience: NEW_PROFILE_CHAT_UI_LAUNCH_TIP_AUDIENCE
            })
          : seedTelemetryOnlyProfileJson(rawJson)
    })
    migrated.authority.close()
  }
  return updateAgentHookSettingsInProfileState(location, enabled)
}

/** Update established SQLite state without initializing a missing profile. */
export function updateAgentHookSettingsInProfileState(
  location: ProfileStateOfflineLocation,
  enabled: boolean
): AgentHookSettingsUpdate {
  const classification = classifyProfileStateStorage(location.dataFile, location.databaseFile)
  if (classification === 'json-only' || classification === 'neither') {
    throw new Error('SQLite profile state is not established for this profile')
  }

  assertSqliteCapability()
  const rawJson = readLegacyJsonForSqliteSync(location, classification)
  if (rawJson !== undefined) {
    readOfflineSqliteDomains(location, [], { rawJson, fastRead: false })
  }
  const opened = openProfileStateDatabase(location.databaseFile, location.profileId)
  try {
    ensureProfileStateAuthorityMarker(location.databaseFile)
    // Only settings is parsed; other saved domains are counted by name, never read, so an
    // established profile's update cannot depend on (or scale with) the rest of its history.
    const domains = readProfileStateDomainsWithRevisionFromDatabase(opened.db, ['settings'], {
      storedDomainLimit: 2
    })
    if (domains.kind === 'unreadable') {
      throw domains.error
    }
    const { revision, storedDomains = [] } = domains
    const persistedSettings = domains.values.get('settings')
    // Any other saved domain distinguishes an existing profile from a sparse import.
    const freshProfile =
      revision === 0
        ? storedDomains.length === 0
        : storedDomains.length === 1 && isTelemetryOnlyProfile({ settings: persistedSettings })
    const defaults = getDefaultPersistedState(homedir())
    const {
      uiLanguagePortugueseMigrationApplied: _migrationApplied,
      nestedWorkerMaxDepthDefaultedToFour: _depthMigrated,
      nativeChatAutoContinueAfterUsageLimitDefaultedOn: _autoContinueMigrated,
      agentLaunchChoices: _launchChoices,
      artifactSharingEnabled: _artifactSharingEnabled,
      floatingTerminalEnabled: _floatingTerminalEnabled,
      floatingTerminalDefaultedForAllUsers: _floatingTerminalDefaulted,
      // A missing choice must stay missing so the loader keeps an existing profile's Mobile item shown.
      showMobileButton: _showMobileButton,
      // The loader keeps the rail, Activity Center and Plugins off for existing profiles without a choice.
      experimentalAppRail: _experimentalAppRail,
      experimentalActivityCenter: _experimentalActivityCenter,
      showPluginsButton: _showPluginsButton,
      // Same for card style and card v2: the loader keeps an existing profile on its saved style without a choice.
      experimentalNewWorktreeCardStyle: _newWorktreeCardStyle,
      experimentalWorktreeCardV2: _experimentalWorktreeCardV2,
      // Same for resume on restart: the loader keeps it off for an existing profile without a choice.
      nativeChatResumeWorkOnRestart: _resumeWorkOnRestart,
      // Same for bot workspace cleanup: the loader keeps it off for an existing profile without a choice.
      workspaceCleanupPolicy: _workspaceCleanupPolicy,
      ...settingsDefaults
    } = defaults.settings
    // Every commit bumps the revision, so revision 0 is a never-written profile; the
    // expectedRevision fence below rejects a racing first save, whose retry then sees it written.
    // An imported telemetry-only profile takes the cohorts its JSON import would have seeded.
    const {
      experimentalUnifiedSidebar: _unifiedSidebar,
      unifiedSidebarView: _unifiedSidebarView,
      ...offlineCohortSeeds
    } = NEW_PROFILE_COHORT_SEEDS
    const cohortSeeds =
      revision === 0 && persistedSettings === undefined
        ? {
            ...offlineCohortSeeds,
            ...ONE_SHOT_MIGRATION_MARKERS.settings,
            // New profiles default resume on restart on; NEW_PROFILE_COHORT_SEEDS omits it so telemetry-only profiles keep it off.
            nativeChatResumeWorkOnRestart: defaults.settings.nativeChatResumeWorkOnRestart
          }
        : freshProfile
          ? TELEMETRY_ONLY_PROFILE_COHORT_SEEDS
          : {}
    const settings = {
      ...settingsDefaults,
      ...cohortSeeds,
      ...(isPlainRecord(persistedSettings) ? persistedSettings : {}),
      ...agentHookMasterPatch(
        isPlainRecord(persistedSettings) ? persistedSettings.agentHookAdmission : undefined,
        enabled
      )
    }
    const replacements = [{ domain: 'settings', payload: JSON.stringify(settings) }]
    if (freshProfile) {
      replacements.push(
        {
          domain: 'ui',
          // A never-written profile saves the full default UI, as its first load would.
          payload: JSON.stringify(
            revision === 0
              ? {
                  ...defaults.ui,
                  ...NEW_PROFILE_UI_SEEDS,
                  groupBy: defaults.ui.groupBy,
                  ...ONE_SHOT_MIGRATION_MARKERS.ui
                }
              : NEW_PROFILE_UI_SEEDS
          )
        },
        {
          domain: 'chatUiLaunchTipAudience',
          payload: JSON.stringify(NEW_PROFILE_CHAT_UI_LAUNCH_TIP_AUDIENCE)
        }
      )
    }
    writeProfileStateDomains(opened.db, { expectedRevision: revision, replacements })
    return {
      settingsPath: location.databaseFile,
      settings: projectAgentHookSettings(settings)
    }
  } finally {
    opened.db.close()
  }
}

export function assertOfflineProfileStateMutationRuntime(): void {
  if (!isProfileStateSqliteAvailable()) {
    throw new Error(
      'Changing agent hooks offline requires the bundled Orca CLI. Run that launcher, or start Orca and retry this command.'
    )
  }
}

function projectAgentHookSettings(
  settings: AgentHookSettingsUpdate['settings']
): AgentHookSettingsUpdate['settings'] {
  return {
    agentCmdOverrides: sanitizeStringRecord(settings.agentCmdOverrides),
    disabledTuiAgents: Array.isArray(settings.disabledTuiAgents)
      ? settings.disabledTuiAgents.filter((value) => typeof value === 'string')
      : []
  }
}

function assertSqliteCapability(): void {
  if (!isProfileStateSqliteAvailable()) {
    throw new Error('SQLite profile state is present but this runtime cannot validate it')
  }
}

function readLegacyJsonForSqliteSync(
  location: ProfileStateOfflineLocation,
  classification: 'sqlite-only' | 'both'
): string | undefined {
  if (classification === 'sqlite-only') {
    if (!existsSync(location.databaseFile)) {
      throw new Error('SQLite profile state has an orphaned database sidecar')
    }
    return undefined
  }
  return readFileSync(location.dataFile, 'utf8')
}

function readAgentHookSettingsFromJson(dataFile: string): AgentHookSettings {
  const settings = existsSync(dataFile)
    ? parseProfileStateRoot(readFileSync(dataFile, 'utf8')).settings
    : getDefaultPersistedState(homedir()).settings
  return readAgentHookSettingsFromSettingsValue(settings)
}

function readAgentHookSettingsFromSettingsValue(value: unknown): AgentHookSettings {
  const settings = isPlainRecord(value) ? value : {}
  const admission = parseAgentHookAdmission(
    settings.agentHookAdmission,
    settings.agentStatusHooksEnabled !== false
  )
  return {
    ...(admission ? { agentHookAdmission: admission } : {}),
    agentStatusHooksEnabled: settings.agentStatusHooksEnabled !== false,
    disabledTuiAgents: normalizeDisabledTuiAgents(settings.disabledTuiAgents)
  }
}
