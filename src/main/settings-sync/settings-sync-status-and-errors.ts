import { createHash } from 'node:crypto'
import type { Store } from '../persistence/loading-store/store'
import type { KeybindingService } from '../keybindings/keybinding-service'
import { isAmbiguousCloudRequestFailure } from '../orca-profiles/cloud-auth/profile-cloud-client'
import {
  SETTINGS_SYNC_CATEGORIES,
  SETTINGS_SYNC_PLATFORM_BUCKETS,
  type SettingsSyncCategories,
  type SettingsSyncPayload,
  type SettingsSyncPlatform,
  type SettingsSyncPlatformSettingsPayload
} from '../../shared/settings-sync/settings-sync-types'
import {
  extractPortablePayload,
  PORTABLE_UI_SETTING_KEYS
} from '../../shared/settings-sync/settings-sync-allowlist'
import {
  canonicalizeSyncPayload,
  filterPayloadByCategories
} from '../../shared/settings-sync/settings-sync-merge'
import { SettingsSyncRequestError } from './settings-sync-client'
import { readSyncableKeybindings } from './settings-sync-keybindings-io'
export { buildSettingsSyncStatus } from './settings-sync-status'

export class SettingsSyncAbortedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SettingsSyncAbortedError'
  }
}

export function currentPlatform(): SettingsSyncPlatform {
  if (
    process.platform === 'darwin' ||
    process.platform === 'win32' ||
    process.platform === 'linux'
  ) {
    return process.platform
  }
  return 'other'
}

export function payloadSha256(payload: SettingsSyncPayload): string {
  return createHash('sha256').update(canonicalizeSyncPayload(payload), 'utf8').digest('hex')
}

export function hasAnyEnabledCategory(categories: SettingsSyncCategories): boolean {
  return SETTINGS_SYNC_CATEGORIES.some((cat) => categories[cat])
}

export function isTerminalSyncErrorCode(errorCode: string | null): boolean {
  return (
    errorCode === 'auth_required' ||
    errorCode === 'account_frozen' ||
    errorCode === 'upgrade_required' ||
    errorCode === 'disabled_by_team_policy' ||
    errorCode === 'cleared_remotely' ||
    errorCode === 'cloud_corrupt'
  )
}

export function mergeBaselinePreservingSkipped(
  previousBase: SettingsSyncPayload | null,
  remotePayload: SettingsSyncPayload,
  configuredCategories: SettingsSyncCategories,
  appliedCategories: SettingsSyncCategories,
  skippedKeys: readonly string[] = []
): SettingsSyncPayload {
  const fromRemote = filterPayloadByCategories(remotePayload, appliedCategories, false)
  const skippedCategories: SettingsSyncCategories = {
    appearance: configuredCategories.appearance && !appliedCategories.appearance,
    terminal: configuredCategories.terminal && !appliedCategories.terminal,
    editor: configuredCategories.editor && !appliedCategories.editor,
    agents: configuredCategories.agents && !appliedCategories.agents,
    workflows: configuredCategories.workflows && !appliedCategories.workflows,
    keybindings: configuredCategories.keybindings && !appliedCategories.keybindings
  }
  const preserved =
    previousBase && hasAnyEnabledCategory(skippedCategories)
      ? filterPayloadByCategories(previousBase, skippedCategories, false)
      : { settings: {} }

  const mergedSettings = { ...preserved.settings, ...fromRemote.settings }
  const mergedUi: Record<string, unknown> = { ...preserved.ui, ...fromRemote.ui }
  const mergedPlatform: SettingsSyncPlatformSettingsPayload = {}
  for (const bucket of SETTINGS_SYNC_PLATFORM_BUCKETS) {
    const combined = {
      ...preserved.platformSettings?.[bucket],
      ...fromRemote.platformSettings?.[bucket]
    }
    if (Object.keys(combined).length > 0) {
      mergedPlatform[bucket] = combined
    }
  }
  let mergedKb = fromRemote.keybindings ?? preserved.keybindings

  // Never advance baseline over individual keys that failed validation or were skipped.
  for (const qKey of skippedKeys) {
    if (qKey === 'keybindings') {
      mergedKb = previousBase?.keybindings
    } else if (qKey.startsWith('settings.')) {
      const k = qKey.slice('settings.'.length)
      if (previousBase && Object.hasOwn(previousBase.settings, k)) {
        mergedSettings[k] = previousBase.settings[k]
      } else {
        delete mergedSettings[k]
      }
    } else if (qKey.startsWith('ui.')) {
      const k = qKey.slice('ui.'.length)
      if (previousBase?.ui && Object.hasOwn(previousBase.ui, k)) {
        mergedUi[k] = previousBase.ui[k]
      } else {
        delete mergedUi[k]
      }
    } else if (qKey.startsWith('platformSettings.')) {
      const rest = qKey.slice('platformSettings.'.length)
      const dot = rest.indexOf('.')
      if (dot > 0) {
        const rawBucket = rest.slice(0, dot)
        const k = rest.slice(dot + 1)
        const bucket = SETTINGS_SYNC_PLATFORM_BUCKETS.find((b) => b === rawBucket)
        if (bucket) {
          const prevBucket = previousBase?.platformSettings?.[bucket]
          if (prevBucket && Object.hasOwn(prevBucket, k)) {
            mergedPlatform[bucket] = { ...mergedPlatform[bucket], [k]: prevBucket[k] }
          } else if (mergedPlatform[bucket]) {
            const copy = { ...mergedPlatform[bucket] }
            delete copy[k]
            if (Object.keys(copy).length > 0) {
              mergedPlatform[bucket] = copy
            } else {
              delete mergedPlatform[bucket]
            }
          }
        }
      }
    }
  }

  return {
    settings: mergedSettings,
    ...(Object.keys(mergedUi).length > 0 ? { ui: mergedUi } : {}),
    ...(Object.keys(mergedPlatform).length > 0 ? { platformSettings: mergedPlatform } : {}),
    ...(mergedKb ? { keybindings: mergedKb } : {})
  }
}

export function classifySyncError(error: unknown): {
  state: 'offline' | 'error' | 'policy-disabled'
  errorCode: string
  errorMessage: string
  retryAfterMs?: number
} {
  if (error instanceof SettingsSyncRequestError) {
    if (error.statusCode === 429) {
      const retrySec = error.retryAfterSeconds ?? 60
      return {
        state: 'error',
        errorCode: 'rate_limited',
        errorMessage: `Too many sync requests. Will retry in ${retrySec}s.`,
        retryAfterMs: retrySec * 1_000
      }
    }
    if (error.statusCode === 401) {
      return {
        state: 'error',
        errorCode: 'auth_required',
        errorMessage: 'Sign in to your Orca account again to resume Settings Sync.'
      }
    }
    if (error.statusCode === 403 && error.errorCode === 'disabled_by_team_policy') {
      return {
        state: 'policy-disabled',
        errorCode: 'disabled_by_team_policy',
        errorMessage: 'Settings Sync is disabled by your organization’s team policy.'
      }
    }
    if (error.statusCode === 403 && error.errorCode === 'account_frozen') {
      return {
        state: 'error',
        errorCode: 'account_frozen',
        errorMessage: 'Settings Sync is unavailable while your account is frozen.'
      }
    }
    if (error.statusCode === 403 && error.errorCode === 'desktop_session_required') {
      return {
        state: 'error',
        errorCode: 'desktop_session_required',
        errorMessage: 'Only Orca desktop sessions can use Settings Sync.'
      }
    }
    if (error.statusCode === 400 && error.errorCode === 'upgrade_required') {
      return {
        state: 'error',
        errorCode: 'upgrade_required',
        errorMessage: 'Update Orca to sync with settings saved by a newer version.'
      }
    }
    if (
      error.statusCode === 413 ||
      error.errorCode === 'payload_too_large' ||
      error.errorCode === 'payload_too_many_keys' ||
      error.errorCode === 'payload_too_many_nodes'
    ) {
      return {
        state: 'error',
        errorCode: error.errorCode ?? 'payload_too_large',
        errorMessage: 'Your portable settings exceed the 240 KB cloud sync limit.'
      }
    }
    if (error.statusCode === 409 && error.errorCode === 'cloud_corrupt') {
      return {
        state: 'error',
        errorCode: 'cloud_corrupt',
        errorMessage:
          'Your cloud copy could not be read. Delete the cloud copy or turn sync back on to reset it.'
      }
    }
    if (error.statusCode === 404) {
      return {
        state: 'error',
        errorCode: 'service_unavailable',
        errorMessage: 'Settings Sync is not enabled on this Orca Cloud environment yet.'
      }
    }
    return {
      state: 'error',
      errorCode: error.errorCode ?? `http_${error.statusCode}`,
      errorMessage: `Settings Sync request failed (HTTP ${error.statusCode}).`
    }
  }
  if (isAmbiguousCloudRequestFailure(error)) {
    return {
      state: 'offline',
      errorCode: 'offline',
      errorMessage: 'Unable to reach Orca Cloud. Changes will sync when reconnected.'
    }
  }
  console.warn('[settings-sync] Unexpected sync error:', error)
  return {
    state: 'error',
    errorCode: 'sync_failed',
    errorMessage: 'Settings Sync encountered an unexpected error. Try again.'
  }
}

export function extractLocalSyncPayload(args: {
  store: Pick<Store, 'getSettings' | 'getUI'>
  keybindings?: Pick<KeybindingService, 'getSnapshot'>
  categories: SettingsSyncCategories
  ignoredKeys?: readonly string[]
}): {
  payload: SettingsSyncPayload
  effectiveCategories: SettingsSyncCategories
  unsyncableKeybindingPaths: string[]
} {
  const kbRead = readSyncableKeybindings(args.keybindings)
  const effectiveCategories: SettingsSyncCategories = kbRead.ok
    ? args.categories
    : { ...args.categories, keybindings: false }
  const payload = extractPortablePayload({
    settings: args.store.getSettings(),
    ui: args.store.getUI(),
    keybindings: kbRead.ok ? kbRead.payload : undefined,
    categories: effectiveCategories,
    ignoredKeys: args.ignoredKeys?.length ? new Set(args.ignoredKeys) : undefined
  })
  return {
    payload,
    effectiveCategories,
    unsyncableKeybindingPaths: kbRead.ok ? kbRead.unsyncableActionPaths : []
  }
}

export function computePortableUiFingerprint(store: Pick<Store, 'getUI'>): string {
  const ui = store.getUI()
  const portable: Record<string, unknown> = {}
  for (const key of PORTABLE_UI_SETTING_KEYS) {
    if (Object.hasOwn(ui, key)) {
      const value: unknown = Reflect.get(ui, key)
      if (value !== undefined) {
        portable[key] = value
      }
    }
  }
  return JSON.stringify(portable)
}
