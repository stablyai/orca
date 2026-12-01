import {
  clearMigrationUnsupportedPty,
  getMigrationUnsupportedPtySnapshot,
  setMigrationUnsupportedPtyPersistenceListener
} from '../../../agent-hooks/observations/migration-unsupported-pty-state'
import { agentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import type { StoreDomains } from '../store-domain-composition'
import type { StoreRuntimeState } from '../store-runtime-state'
import { scheduleSave } from '../profile-writing/write-scheduling'
import {
  registerLoadedPaneIdentity,
  type LoadedProfilePaneIdentity
} from './register-loaded-pane-identity'
import type { ProfileStateStartupPaneAlias } from '../profile-writing/profile-state-authority'

export class ProfileStoreBindings {
  private readonly paneIdentity: LoadedProfilePaneIdentity
  constructor(
    private readonly runtime: StoreRuntimeState,
    private readonly domains: StoreDomains,
    normalized: LoadedProfilePaneIdentity,
    private readonly unboundAliases: readonly ProfileStateStartupPaneAlias[]
  ) {
    this.paneIdentity = {
      migrationUnsupportedEntries: normalized.migrationUnsupportedEntries,
      legacyPaneKeyAliasEntries: normalized.legacyPaneKeyAliasEntries
    }
  }

  install(): void {
    setMigrationUnsupportedPtyPersistenceListener((entries) => {
      this.runtime.state.migrationUnsupportedPtyEntries = entries
      scheduleSave(this.domains.scheduling, ['migrationUnsupportedPtyEntries'])
    })
    agentHookServer.setPaneKeyAliasPersistenceListener((entries) => {
      this.runtime.state.legacyPaneKeyAliasEntries = entries
      scheduleSave(this.domains.scheduling, ['legacyPaneKeyAliasEntries'])
    })
  }

  restorePaneIdentity(): void {
    // Alias replay must never publish a partially loaded registry into either profile.
    setMigrationUnsupportedPtyPersistenceListener(null)
    agentHookServer.setPaneKeyAliasPersistenceListener(null)
    try {
      for (const entry of getMigrationUnsupportedPtySnapshot()) {
        clearMigrationUnsupportedPty(entry.ptyId)
      }
      agentHookServer.clearProfilePaneKeyAliases()
      registerLoadedPaneIdentity(this.paneIdentity, this.unboundAliases)
    } finally {
      this.install()
    }
  }
}
