import type { OnboardingAgentSurfaceCohort } from '#shared/telemetry/telemetry-settings-types'
import { homedir } from 'node:os'
import { normalizeProxyUrl } from '#shared/network/network-proxy'
import { normalizeKagiSessionLink } from '#shared/browser/navigation/browser-url'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import type { ChatUiLaunchTipAudience } from '#shared/feature-education/chat-ui-launch-tip-audience'
import type { SshPtyConsumerRecovery } from '#shared/remote-runtime/ssh/ssh-types'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import { pruneLocalTerminalScrollbackBuffers } from '#shared/workspace-session/workspace-session-terminal-buffers'
import { pruneWorkspaceSessionBrowserHistory } from '#shared/workspace-session/workspace-session-browser-history'
import { clearMissingProjectGroupMemberships } from '#shared/project/groups/project-groups'
import { migrateWorkspaceSessionTerminalScrollbackSnapshots } from '../../../pty/scrollback/terminal-scrollback-snapshots'
import { logStartupMilestone } from '../../../diagnostics/startup-diagnostics'
import {
  PROTECTED_SECRET_SLOT,
  sshPtyOwnerLeaseSecretSlot
} from '../../../credentials/protected-secret-persistence'
import {
  isLegacyOpenCodeSessionCookie,
  isLegacySshPtyOwnerLease
} from '../../leasing-ssh-ptys/secret-validation'
import { readGitHubCacheDatabase } from '../github-cache/github-cache-database'
import { retainLegacyOpenCodeGoApiKey } from './legacy-opencode-go-api-key-migration'
import { normalizeWorktreeLinkedItemMetadata } from '../../tracking-repos/worktree-metadata-normalization'
import { migrateLoadedAutomations } from './loaded-automation-migrations'
import {
  ENCRYPTED_SSH_PTY_OWNER_LEASE_MAX_LENGTH,
  normalizeSshPtyConsumerRecovery
} from '../../leasing-ssh-ptys/ssh-normalization'
import {
  mergeProjectHostSetupCompatibilityState,
  projectHostSetupCompatibilityStateEqual
} from '../../tracking-repos/project-host-compatibility'
import { carryLocalTasksToSuccessorProjects } from '../../tracking-repos/local-task-project-changes'
import { backfillFolderScopeConnectionIds } from '../../restoring-sessions/folder-scope-migration'
import { prepareLoadedTerminalSettings } from './prepare-loaded-terminal-settings'
import { prepareLoadedProfileSettings } from './prepare-loaded-profile-settings'
import { normalizeLoadedProfileState } from './normalize-loaded-profile-state'
import { keepBotWorkspacesCleanupOffForExistingProfiles } from './bot-workspaces-cleanup-cohort'
import {
  isActualPlainObject,
  isReservedPrototypeKey
} from '#shared/settings/desktop-settings-value-checks'

import type { StoreRuntimeState } from '../store-runtime-state'
import type { LoadedCohortMigrationOperations } from './loaded-cohort-migrations'

type LoadedProfileState = PersistedState & {
  settings: PersistedState['settings'] & { experimentalNativeChat?: unknown }
}

type LoadedStateParsingOperationsRuntime = Pick<
  StoreRuntimeState,
  | 'automationRunsChanges'
  | 'dataFile'
  | 'githubCache'
  | 'load'
  | 'protectedSecrets'
  | 'storageAuthority'
  | 'terminalScrollbackSnapshotStorage'
>

export class LoadedStateParsingOperations {
  constructor(
    private readonly runtime: LoadedStateParsingOperationsRuntime,
    private readonly cohorts: LoadedCohortMigrationOperations
  ) {}

  /** Imported documents use normal migration/decryption; invalid input must not fall back to unrelated disk state. */
  loadSerialized(raw: string): PersistedState {
    return this.loadInternal(raw)
  }

  loadFromAuthority(
    raw: string | undefined,
    assignOnboardingAgentSurfaceCohort?: () => OnboardingAgentSurfaceCohort
  ): PersistedState {
    return this.loadInternal(raw, undefined, assignOnboardingAgentSurfaceCohort)
  }

  loadParsedFromAuthority(
    parsed: Record<string, unknown> | undefined,
    assignOnboardingAgentSurfaceCohort?: () => OnboardingAgentSurfaceCohort
  ): PersistedState {
    return this.loadInternal(undefined, parsed, assignOnboardingAgentSurfaceCohort)
  }

  private loadInternal(
    serialized?: string,
    parsedInput?: Record<string, unknown>,
    assignOnboardingAgentSurfaceCohort?: () => OnboardingAgentSurfaceCohort
  ): PersistedState {
    // Pre-telemetry profiles lack cohort fields, so source existence determines upgrade status.
    const fileExistedOnLoad = serialized !== undefined || parsedInput !== undefined
    logStartupMilestone('persistence-load-start', {
      fileExists: fileExistedOnLoad
    })

    let result: PersistedState | null = null
    let parsed: LoadedProfileState | undefined
    let rawSavedProfile: unknown
    let chatUiLaunchTipAudience: ChatUiLaunchTipAudience | null = null
    try {
      if (fileExistedOnLoad) {
        const readStartedAt = performance.now()
        const raw = parsedInput === undefined ? serialized : undefined
        if (raw !== undefined) {
          logStartupMilestone('persistence-read-done', {
            bytes: Buffer.byteLength(raw),
            durationMs: Math.round(performance.now() - readStartedAt)
          })
          logStartupMilestone('persistence-json-parse-start')
          parsed = JSON.parse(raw)
          logStartupMilestone('persistence-json-parse-done')
        } else {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Legacy partial records enter the existing domain normalizers through this loader type.
          parsed = parsedInput as PersistedState
        }
        if (!isActualPlainObject(parsed)) {
          throw new Error('Profile state startup snapshot is missing')
        }
        rawSavedProfile = parsed
        parsed = copyLoadedRootForRepair(parsed, () => {
          this.runtime.load.requestSave()
        })
        parsed = this.cohorts.migrateCohortSeeds(parsed, true)
        // Freeze audience before defaults or migrations alter the saved Chat UI state.
        chatUiLaunchTipAudience = this.cohorts.captureChatUiLaunchTipAudience(rawSavedProfile)
        this.runtime.load.keepExperimentalNativeChat(
          parsed.settings && Object.hasOwn(parsed.settings, 'experimentalNativeChat')
            ? { experimentalNativeChat: parsed.settings.experimentalNativeChat }
            : undefined
        )
        if (parsed.settings?.opencodeSessionCookie) {
          parsed.settings.opencodeSessionCookie = this.runtime.protectedSecrets.decrypt(
            PROTECTED_SECRET_SLOT.opencodeSessionCookie,
            parsed.settings.opencodeSessionCookie,
            isLegacyOpenCodeSessionCookie
          )
        }
        retainLegacyOpenCodeGoApiKey(parsed.settings, this.runtime.protectedSecrets)
        if (parsed.settings?.httpProxyUrl) {
          const decryptedProxy = this.runtime.protectedSecrets.decryptWithStatus(
            PROTECTED_SECRET_SLOT.httpProxyUrl,
            parsed.settings.httpProxyUrl,
            (value) => normalizeProxyUrl(value).ok
          )
          // Preserve failed proxy ciphertext as inert data; only valid URLs may configure networking.
          if (
            decryptedProxy.status === 'unavailable' ||
            (decryptedProxy.status === 'failed' && !decryptedProxy.plaintext)
          ) {
            parsed.settings.httpProxyUrl = ''
          } else if (normalizeProxyUrl(decryptedProxy.plaintext).ok) {
            parsed.settings.httpProxyUrl = decryptedProxy.plaintext
          } else {
            console.warn(
              '[persistence] httpProxyUrl could not be decrypted — clearing the stored proxy URL. Re-enter it in Settings > Advanced > Network.'
            )
            parsed.settings.httpProxyUrl = ''
            this.runtime.protectedSecrets.removeRetainedBlob(PROTECTED_SECRET_SLOT.httpProxyUrl)
            this.runtime.load.requestSave()
          }
        }
        if (parsed.ui?.browserKagiSessionLink) {
          parsed.ui.browserKagiSessionLink = this.runtime.protectedSecrets.decrypt(
            PROTECTED_SECRET_SLOT.browserKagiSessionLink,
            parsed.ui.browserKagiSessionLink,
            (value) => normalizeKagiSessionLink(value) !== null
          )
        }
        parsed.sshPtyConsumerRecoveries = (
          Array.isArray(parsed.sshPtyConsumerRecoveries) ? parsed.sshPtyConsumerRecoveries : []
        )
          .map((record) =>
            normalizeSshPtyConsumerRecovery(record, ENCRYPTED_SSH_PTY_OWNER_LEASE_MAX_LENGTH)
          )
          .filter((record): record is SshPtyConsumerRecovery => record !== null)
          .map((record) => {
            const slot = sshPtyOwnerLeaseSecretSlot(record.targetId)
            const decrypted = this.runtime.protectedSecrets.decryptWithStatus(
              slot,
              record.ownerLease,
              isLegacySshPtyOwnerLease
            )
            const normalized =
              decrypted.status === 'unavailable' ||
              (decrypted.status === 'failed' && !decrypted.plaintext)
                ? record
                : normalizeSshPtyConsumerRecovery({ ...record, ownerLease: decrypted.plaintext })
            if (!normalized) {
              this.runtime.protectedSecrets.removeRetainedBlob(slot)
            }
            return normalized
          })
          .filter((record): record is SshPtyConsumerRecovery => record !== null)

        const terminalSettings = prepareLoadedTerminalSettings(parsed, () => {
          this.runtime.load.requestSave()
        })
        const profileSettings = prepareLoadedProfileSettings(
          parsed,
          terminalSettings.defaults,
          () => {
            this.runtime.load.requestSave()
          }
        )
        result = normalizeLoadedProfileState(parsed, terminalSettings, profileSettings, () => {
          this.runtime.load.requestSave()
        })
      }
    } catch (err) {
      console.error('[persistence] Failed to load imported profile state:', err)
      throw new Error('Failed to load imported profile state', { cause: err })
    }

    if (result === null) {
      result = this.cohorts.migrateCohortSeeds(getDefaultPersistedState(homedir()), false)
    }

    const workspaceSession = pruneWorkspaceSessionBrowserHistory(
      pruneLocalTerminalScrollbackBuffers(result.workspaceSession, result.repos)
    )
    const migratedScrollback = migrateWorkspaceSessionTerminalScrollbackSnapshots(
      workspaceSession,
      this.runtime.terminalScrollbackSnapshotStorage
    )
    if (migratedScrollback.changed) {
      this.runtime.load.requestSave()
    }
    const repos = clearMissingProjectGroupMemberships(result.repos, result.projectGroups ?? [])
    const projectHostSetupCompatibility = mergeProjectHostSetupCompatibilityState(result, repos)
    if (!projectHostSetupCompatibilityStateEqual(result, projectHostSetupCompatibility)) {
      this.runtime.load.requestSave()
    }

    if (result.localTasksByProject !== undefined) {
      result.localTasksByProject = carryLocalTasksToSuccessorProjects(
        result.localTasksByProject,
        result,
        projectHostSetupCompatibility
      )
    }

    result = migrateLoadedAutomations(
      result,
      { repos, ...projectHostSetupCompatibility },
      this.runtime
    )

    const folderScopeConnectionMigration = backfillFolderScopeConnectionIds({
      ...result,
      repos,
      ...projectHostSetupCompatibility,
      workspaceSession: migratedScrollback.session
    })
    if (folderScopeConnectionMigration.changed) {
      this.runtime.load.requestSave()
    }
    result = folderScopeConnectionMigration.state

    if (normalizeWorktreeLinkedItemMetadata(result)) {
      this.runtime.load.requestSave()
    }

    // The retired upgrade tip's audience record is dropped from saved state.
    const loaded: PersistedState & { nativeChatUpgradeTipAudience?: unknown } = result
    const { nativeChatUpgradeTipAudience: retiredUpgradeTipAudience, ...current } = loaded
    if (retiredUpgradeTipAudience !== undefined) {
      this.runtime.load.requestSave()
    }
    const audience =
      chatUiLaunchTipAudience ?? this.cohorts.captureChatUiLaunchTipAudience(undefined)
    const migrated = {
      ...this.cohorts.carryChatUiChoices(
        this.cohorts.seedDeleteOrcaChatsWithWorkspace(
          keepBotWorkspacesCleanupOffForExistingProfiles(
            this.cohorts.keepMobileButtonForExistingProfiles(
              this.cohorts.keepAppRailAndActivityCenterOffForExistingProfiles(
                this.cohorts.seedWorktreeCardStyle(
                  this.cohorts.keepResumeOnRestartOffForExistingProfiles(
                    this.cohorts.migrateTelemetry(
                      current,
                      fileExistedOnLoad,
                      assignOnboardingAgentSurfaceCohort
                    ),
                    parsed
                  ),
                  rawSavedProfile
                ),
                rawSavedProfile
              ),
              rawSavedProfile
            ),
            rawSavedProfile,
            this.runtime
          ),
          rawSavedProfile
        ),
        parsed,
        audience
      ),
      chatUiLaunchTipAudience: audience
    }

    // Cache precedence, resolved once: an inline legacy cache, else an older build's sidecar,
    // else the saved rows. Whatever wins is saved as rows, which retires any sidecar it supersedes.
    const legacyCache = migrated.githubCache
    const hasLegacyCache =
      Object.keys(legacyCache?.pr ?? {}).length > 0 ||
      Object.keys(legacyCache?.issue ?? {}).length > 0
    const stored = readStoredGitHubCache(this.runtime.dataFile)
    if (hasLegacyCache) {
      this.runtime.load.requestSave()
    } else if (stored?.cache) {
      migrated.githubCache = stored.cache
    }
    const sidecarHash = stored?.sidecarHash ?? null
    this.runtime.githubCache.adoptLoaded({
      // An inline cache saves even if no poll refreshes it; an imported sidecar saves so it retires.
      needsSave: hasLegacyCache || (Boolean(stored?.cache) && sidecarHash !== null),
      legacyFileHash: sidecarHash,
      // Unread rows or an unread sidecar may hold newer entries than this session will poll.
      unreadable: stored?.unavailable ?? false
    })

    logStartupMilestone('persistence-load-done', () => ({
      repos: migrated.repos.length,
      workspaceSessionBytes: Buffer.byteLength(JSON.stringify(migrated.workspaceSession))
    }))
    return migrated
  }
}

function copyPlainWithoutReservedKeys(
  source: Record<string, unknown>,
  markNeedsSave: () => void
): Record<string, unknown> {
  const copy: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(source)) {
    if (isReservedPrototypeKey(key)) {
      markNeedsSave()
      continue
    }
    copy[key] = value
  }
  return copy
}

function guardEncryptedStringSlot(
  container: Record<string, unknown>,
  key: string,
  fallback: string | null,
  markNeedsSave: () => void
): void {
  if (!Object.hasOwn(container, key)) {
    return
  }
  const value = container[key]
  if (value === undefined || typeof value === 'string' || (fallback === null && value === null)) {
    return
  }
  container[key] = fallback
  markNeedsSave()
}

function copyLoadedRootForRepair(
  raw: Record<string, unknown>,
  markNeedsSave: () => void
): LoadedProfileState {
  const copy = copyPlainWithoutReservedKeys(raw, markNeedsSave)
  if (Object.hasOwn(copy, 'settings') && copy.settings !== undefined) {
    if (isActualPlainObject(copy.settings)) {
      const settingsCopy = copyPlainWithoutReservedKeys(copy.settings, markNeedsSave)
      if (
        Object.hasOwn(settingsCopy, 'telemetry') &&
        settingsCopy.telemetry !== undefined &&
        !isActualPlainObject(settingsCopy.telemetry)
      ) {
        delete settingsCopy.telemetry
        markNeedsSave()
      }
      guardEncryptedStringSlot(settingsCopy, 'opencodeSessionCookie', '', markNeedsSave)
      guardEncryptedStringSlot(settingsCopy, 'httpProxyUrl', '', markNeedsSave)
      copy.settings = settingsCopy
    } else {
      copy.settings = {}
      markNeedsSave()
    }
  }
  if (Object.hasOwn(copy, 'ui') && copy.ui !== undefined) {
    if (isActualPlainObject(copy.ui)) {
      const uiCopy = copyPlainWithoutReservedKeys(copy.ui, markNeedsSave)
      guardEncryptedStringSlot(uiCopy, 'browserKagiSessionLink', null, markNeedsSave)
      copy.ui = uiCopy
    } else {
      copy.ui = {}
      markNeedsSave()
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Shallow repaired copy enters existing domain normalizers.
  return copy as LoadedProfileState
}

function readStoredGitHubCache(
  dataFile: string
): ReturnType<typeof readGitHubCacheDatabase> | null {
  try {
    return readGitHubCacheDatabase(dataFile)
  } catch (error) {
    // A disposable cache must never block startup; the first poll refills it.
    console.warn('[persistence] Failed to read github cache:', error)
    return null
  }
}
