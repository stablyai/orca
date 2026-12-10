import {
  RUNTIME_CAPABILITIES,
  type RuntimeCapability
} from '../../shared/remote-runtime/protocol/protocol-version'
import { HEAVY_COMMAND_RUNTIME_CAPABILITY } from '../../shared/host-workloads/heavy-command-types'
import { isSqliteAvailable } from '../sqlite/sync-database'

export function availableHostRuntimeCapabilities(): readonly RuntimeCapability[] {
  return isSqliteAvailable()
    ? RUNTIME_CAPABILITIES
    : RUNTIME_CAPABILITIES.filter((capability) => capability !== HEAVY_COMMAND_RUNTIME_CAPABILITY)
}
