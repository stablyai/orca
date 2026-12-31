import { installWslOrcadAccountShim } from '../startup/wsl-startup/wsl-orcad-account-env-wiring'
import { reconcileRetainedCodexPanes } from '../startup/pty-startup/desktop-terminal-restore'
import { getDaemonProvider } from '../daemon/providers/lifecycle/daemon-provider-state'
import {
  peekCodexPaneAccount,
  warmCodexPaneAccounts
} from '../codex/configuration/homes/codex-pane-account-registry'
import {
  createDesktopCodexSessionMigration,
  recordCodexMigrationLaunch
} from '../codex/history/backfill/desktop-codex-session-migration'
import { stopCodexAccountHistoryWork } from '../codex/history/shared-store/codex-account-history-index'
import type { CodexRuntimeHomeService } from '../codex-accounts/runtime-home-service'
import type { createOrcadAccountServices } from '../orcad/account-launch/orcad-account-services'
import type { Store } from '../persistence/loading-store/store'
import {
  desktopAccountOptions,
  startDesktopAccountTasks,
  watchCodexHistorySettings
} from '../providers/accounts/desktop-account-inputs'
import type { CodexHomePtySpawnedLifecycleArgs } from '../pty/host-env/types'
import type { BackendCoreHost } from './core-runtime'
import type { BackendServiceCleanup } from './service-composition'

export async function startDesktopAccounts(
  store: Store,
  registerCleanup: (cleanup: BackendServiceCleanup) => void,
  createAccounts: (
    options: ReturnType<typeof desktopAccountOptions>
  ) => ReturnType<typeof createOrcadAccountServices>,
  desktopTerminal: BackendCoreHost['desktopTerminal'],
  providerReady: Promise<void>,
  onStarted: (home: CodexRuntimeHomeService) => void
) {
  const desktop = createDesktopAccountStartup(store, registerCleanup)
  const accountLaunch = createAccounts(desktop.options)
  if (!accountLaunch) {
    return { accountLaunch, desktopTerminal }
  }
  installWslOrcadAccountShim(store, accountLaunch)
  await desktop.start(accountLaunch.codexRuntimeHome, providerReady)
  onStarted(accountLaunch.codexRuntimeHome)
  return { accountLaunch, desktopTerminal: { ...desktopTerminal, ...desktop.pty } }
}

function createDesktopAccountStartup(
  store: Store,
  registerCleanup: (cleanup: BackendServiceCleanup) => void
): {
  options: ReturnType<typeof desktopAccountOptions>
  start(home: CodexRuntimeHomeService, providerReady: Promise<void>): Promise<void>
  pty: {
    onCodexHomePtySpawned(args: CodexHomePtySpawnedLifecycleArgs): void
    onPtyExit(id: string, exitSequence: number): void
  }
} {
  let runtimeHome: CodexRuntimeHomeService | undefined
  let stopping = false
  const migration = createDesktopCodexSessionMigration(
    store,
    () => runtimeHome,
    () => stopping
  )
  return {
    options: desktopAccountOptions(migration),
    async start(home, providerReady) {
      runtimeHome = home
      const unwatch = watchCodexHistorySettings(store, home)
      registerCleanup(() => {
        stopping = true
        stopCodexAccountHistoryWork()
        unwatch()
      })
      await Promise.all([startDesktopAccountTasks(store, migration), warmCodexPaneAccounts()])
      void providerReady.then(() => {
        if (!stopping && getDaemonProvider()) {
          void reconcileRetainedCodexPanes(home, () => store.getSettings(), 'backend').catch(
            (error) => console.warn('[codex] retained pane reconciliation failed:', error)
          )
        }
      })
    },
    pty: {
      onCodexHomePtySpawned: (args) =>
        recordCodexMigrationLaunch(migration, runtimeHome, args, peekCodexPaneAccount),
      onPtyExit: (id, sequence) => migration.finishLaunch(id, sequence)
    }
  }
}
