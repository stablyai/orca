import { join } from 'node:path'
import { warmProviderAccountCatalog } from './provider-account-catalog-warmup'
import { createDesktopCodexSessionMigration } from '../../codex/history/backfill/desktop-codex-session-migration'
import type { Store } from '../../persistence/loading-store/store'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import {
  createProviderAccountServices,
  type ProviderAccountStatusBarVisibilitySource
} from './provider-account-services'
import type { ClaudeStatusLineRateLimits } from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'

export function createDesktopProviderAccountServices(
  store: Store,
  isQuitting: () => boolean,
  statusBarVisibility: ProviderAccountStatusBarVisibilitySource,
  setClaudeStatusLineListener: (listener: (event: ClaudeStatusLineRateLimits) => void) => void
) {
  let runtimeHome: ReturnType<typeof createProviderAccountServices>['codexRuntimeHome'] | undefined
  const migration = createDesktopCodexSessionMigration(store, () => runtimeHome, isQuitting)
  const services = createProviderAccountServices(store, {
    codexAccountLifecycle: { onHostSystemDefaultSelected: migration.requestRun },
    setClaudeStatusLineListener,
    statusBarVisibility,
    readingsFilePath: join(getCanonicalUserDataPath(), 'orca-usage-readings.json')
  })
  runtimeHome = services.codexRuntimeHome
  migration.scheduleInitialRun()
  return {
    ...services,
    applySettings: (...args: Parameters<typeof services.applySettings>) => {
      services.applySettings(...args)
      warmProviderAccountCatalog(args[0])
    },
    migration
  }
}
