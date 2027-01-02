import {
  mergeSystemCodexConfigIntoRuntime,
  type CodexConfigMirrorHomes,
  type MirroredCodexConfig
} from './codex-config-mirror-merge'
import {
  guardSystemConfigForRuntimeMerge,
  prepareSystemConfigForFreshRuntimeMirror,
  prepareSystemConfigForRuntimeMirror
} from './codex-config-mirror-source'
import type { CodexSettingsBaselineObservation } from './config-settings-baseline'

type LegacySharedHomeOwnership = {
  recorded: boolean
  mcpServers: ReadonlySet<string>
  mcpServerRoot: boolean
  refusals: ReadonlySet<string>
  toolApprovals?: ReadonlySet<string> | null
}

// The last baseline identifies system-owned MCP servers; the one-way refresh advances only its permissions.
export function getLegacySharedHomeOwnership(
  observation: CodexSettingsBaselineObservation
): LegacySharedHomeOwnership {
  if (observation.kind === 'indeterminate') {
    throw new Error('Codex settings baseline could not be read')
  }
  if (observation.kind === 'absent') {
    return { recorded: false, mcpServers: new Set(), mcpServerRoot: true, refusals: new Set() }
  }
  const { mcpServers, mcpServerRoot, mirroredRefusals, mirroredToolApprovals } =
    observation.baseline
  return {
    recorded: true,
    mcpServers,
    mcpServerRoot,
    refusals: mirroredRefusals,
    toolApprovals: mirroredToolApprovals
  }
}

export function mergeSystemConfigIntoLegacySharedConfig(
  runtimeConfig: string | null,
  rawSystemConfig: string,
  homes: CodexConfigMirrorHomes,
  ownership: LegacySharedHomeOwnership,
  daemonGuarded: boolean
): MirroredCodexConfig {
  if (runtimeConfig === null) {
    return prepareSystemConfigForFreshRuntimeMirror(rawSystemConfig, homes.system, homes.runtime)
  }
  return mergeSystemCodexConfigIntoRuntime(
    runtimeConfig,
    guardSystemConfigForRuntimeMerge(
      prepareSystemConfigForRuntimeMirror(rawSystemConfig, homes.system, homes.runtime),
      homes.runtime.path,
      daemonGuarded
    ),
    homes,
    ownership.mcpServers,
    ownership.mcpServerRoot,
    ownership.refusals,
    ownership.toolApprovals
  )
}
