import { advertisedOrcadMigrationBlobCapabilities } from '../../../shared/orcad-migration/orcad-migration-blob-transfer'
import { SESSION_TERMINAL_SCROLLBACK_READ_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import { ORCAD_MIGRATION_STAYED_TABS_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/protocol/orcad-runtime-capabilities'
import { servesWslMovedPaneHistory } from './orcad-migration-wsl-destination'

/**
 * Migration blob kinds this host installs, plus the stored-scrollback read a WSL move's destination
 * serves and the tabs it takes later. Those three stay off everywhere but a WSL host.
 */
export function advertisedOrcadMigrationDestinationCapabilities(): string[] {
  const wslHost = servesWslMovedPaneHistory()
  return [
    ...advertisedOrcadMigrationBlobCapabilities({ wslHost }),
    ...(wslHost
      ? [
          SESSION_TERMINAL_SCROLLBACK_READ_RUNTIME_CAPABILITY,
          ORCAD_MIGRATION_STAYED_TABS_RUNTIME_CAPABILITY
        ]
      : [])
  ]
}
