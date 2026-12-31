import { join } from 'node:path'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import { installProviderAccountCatalogWarmup } from './provider-account-catalog-warmup'
import type { CodexSessionMigrationScheduler } from '../../codex/history/backfill/codex-session-migration-scheduler'
import type { CodexRuntimeHomeService } from '../../codex-accounts/runtime-home-service'
import type { Store } from '../../persistence/loading-store/store'
import {
  hasOpenCodeGoApiKey,
  readOpenCodeGoApiKey,
  saveOpenCodeGoApiKey
} from '../../opencode/accounts/opencode-go-api-key-store'

export function desktopAccountOptions(migration: CodexSessionMigrationScheduler): {
  codexAccountLifecycle: { onHostSystemDefaultSelected: () => void }
  readingsFilePath: string
} {
  return {
    codexAccountLifecycle: { onHostSystemDefaultSelected: migration.requestRun },
    readingsFilePath: join(getCanonicalUserDataPath(), 'orca-usage-readings.json')
  }
}

export function watchCodexHistorySettings(
  store: Store,
  runtimeHome: CodexRuntimeHomeService
): () => void {
  // Saving the field rewrites it even unchanged; only a new host folder or sharing switch counts.
  const importSetting = (): string =>
    `${store.getSettings().codexSessionSourceHome?.host ?? ''}\0${store.getSettings().codexShareHistoryAcrossAccounts}`
  let lastImportSetting = importSetting()
  return store.onSettingsChanged(() => {
    const next = importSetting()
    if (next !== lastImportSetting) {
      lastImportSetting = next
      runtimeHome.importCodexHistoryInBackground({ settingChanged: true })
    }
  })
}

export function startDesktopAccountTasks(
  store: Store,
  migration: CodexSessionMigrationScheduler
): Promise<void> {
  // Defer shared-home migration; compatibility launches re-arm non-destructive scans for new rollouts (#4444, #8612, #12480).
  migration.scheduleInitialRun()
  installProviderAccountCatalogWarmup(store)
  return store.parts.preferences.migrateLegacyOpenCodeGoApiKey({
    has: hasOpenCodeGoApiKey,
    read: readOpenCodeGoApiKey,
    save: saveOpenCodeGoApiKey
  })
}
