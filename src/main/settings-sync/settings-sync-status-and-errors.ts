import { createHash } from 'node:crypto'
import type { Store } from '../persistence/loading-store/store'
import type { KeybindingService } from '../keybindings/keybinding-service'
import type { OrcaAccountService } from '../orca-profiles/orca-account-service'
import { isAmbiguousCloudRequestFailure } from '../orca-profiles/cloud-auth/profile-cloud-client'
import { isManagedAuthBlocked } from '../../shared/orca-profiles/orca-managed-auth-gate'
import {
  SETTINGS_SYNC_CATEGORIES,
  type SettingsSyncCategories,
  type SettingsSyncPayload,
  type SettingsSyncPendingChoice,
  type SettingsSyncPlatform,
  type SettingsSyncState,
  type SettingsSyncStatus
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
import type { PersistedSettingsSyncState } from './settings-sync-state-store'
import { readSyncableKeybindings } from './settings-sync-keybindings-io'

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

export function mergeBaselinePreservingSkipped(
  previousBase: SettingsSyncPayload | null,
  remotePayload: SettingsSyncPayload,
  configuredCategories: SettingsSyncCategories,
  appliedCategories: SettingsSyncCategories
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
  if (!previousBase || !hasAnyEnabledCategory(skippedCategories)) {
    return fromRemote
  }
  const preserved = filterPayloadByCategories(previousBase, skippedCategories, false)
  const mergedSettings = { ...preserved.settings, ...fromRemote.settings }
  const mergedUi = preserved.ui || fromRemote.ui ? { ...preserved.ui, ...fromRemote.ui } : undefined
  const mergedKb = fromRemote.keybindings ?? preserved.keybindings
  return {
    settings: mergedSettings,
    ...(mergedUi && Object.keys(mergedUi).length > 0 ? { ui: mergedUi } : {}),
    ...(mergedKb ? { keybindings: mergedKb } : {})
  }
}

export function classifySyncError(error: unknown): {
  state: 'offline' | 'error'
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
        errorMessage: 'Only Orca desktop sessions can modify synced settings.'
      }
    }
    if (error.statusCode === 400 && error.errorCode === 'upgrade_required') {
      return {
        state: 'error',
        errorCode: 'upgrade_required',
        errorMessage: 'Update Orca to sync with settings saved by a newer version.'
      }
    }
    if (error.statusCode === 413) {
      return {
        state: 'error',
        errorCode: 'payload_too_large',
        errorMessage: 'Your portable settings exceed the 240 KB cloud sync size limit.'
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
}): {
  payload: SettingsSyncPayload
  effectiveCategories: SettingsSyncCategories
} {
  const kbRead = readSyncableKeybindings(args.keybindings)
  const effectiveCategories: SettingsSyncCategories = kbRead.ok
    ? args.categories
    : { ...args.categories, keybindings: false }
  const payload = extractPortablePayload({
    settings: args.store.getSettings(),
    ui: args.store.getUI(),
    keybindings: kbRead.ok ? kbRead.payload : undefined,
    categories: effectiveCategories
  })
  return { payload, effectiveCategories }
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

export function buildSettingsSyncStatus(args: {
  orcaAccount: Pick<OrcaAccountService, 'getAuthStatus'>
  persisted: PersistedSettingsSyncState
  runtimeState: SettingsSyncState
  errorMessage: string | null
  errorCode: string | null
  pendingFirstSyncChoice: SettingsSyncPendingChoice | null
}): SettingsSyncStatus {
  const auth = args.orcaAccount.getAuthStatus()
  const connected =
    auth.state === 'connected' && Boolean(auth.cloud?.userId) && !isManagedAuthBlocked(auth)
  let state: SettingsSyncState
  if (!connected) {
    state = 'account-required'
  } else if (args.runtimeState === 'syncing') {
    state = 'syncing'
  } else if (args.runtimeState === 'offline') {
    state = 'offline'
  } else if (args.errorMessage) {
    state = 'error'
  } else if (!args.persisted.enabled) {
    state = 'disabled'
  } else if (args.persisted.lastSyncedAt !== null) {
    state = 'synced'
  } else {
    state = 'idle'
  }
  return {
    accountConnected: connected,
    accountConfigured: auth.configured,
    accountEmail: auth.cloud?.email ?? null,
    enabled: connected && args.persisted.enabled,
    state,
    categories: { ...args.persisted.categories },
    lastSyncedAt: args.persisted.lastSyncedAt,
    lastSyncedRevision: args.persisted.lastSyncedRevision,
    lastRemoteUpdatedAt: args.persisted.lastRemoteUpdatedAt,
    lastRemoteUpdatedBy: args.persisted.lastRemoteUpdatedBy,
    canUndoLastSync:
      connected &&
      args.persisted.lastBackupBeforePull !== null &&
      args.persisted.userId === auth.cloud?.userId,
    lastBackupAt: args.persisted.lastBackupBeforePull?.createdAt ?? null,
    errorMessage: connected ? args.errorMessage : null,
    errorCode: connected ? args.errorCode : null,
    pendingFirstSyncChoice: connected ? args.pendingFirstSyncChoice : null
  }
}
