import { setMigrationUnsupportedPty } from '../../../agent-hooks/observations/migration-unsupported-pty-state'
import { agentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import { registerPersistedPaneKeyAlias } from '../../restoring-sessions/pane-alias-normalization'
import type { MigrationUnsupportedPtyEntry } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { LegacyPaneKeyAliasEntry } from '../../../../shared/orca-profiles/persisted-state-types'
import type { ProfileStateStartupPaneAlias } from '../profile-writing/profile-state-authority'

export type LoadedProfilePaneIdentity = {
  migrationUnsupportedEntries: readonly MigrationUnsupportedPtyEntry[]
  legacyPaneKeyAliasEntries: readonly LegacyPaneKeyAliasEntry[]
}

export function registerLoadedPaneIdentity(
  normalized: LoadedProfilePaneIdentity,
  unboundPaneAliases: readonly ProfileStateStartupPaneAlias[]
): void {
  for (const entry of unboundPaneAliases) {
    agentHookServer.registerPaneKeyAlias(
      entry.legacyPaneKey,
      entry.stablePaneKey,
      undefined,
      entry.updatedAt
    )
  }
  for (const entry of normalized.migrationUnsupportedEntries) {
    setMigrationUnsupportedPty(entry)
  }
  for (const entry of normalized.legacyPaneKeyAliasEntries) {
    registerPersistedPaneKeyAlias(entry)
  }
}
