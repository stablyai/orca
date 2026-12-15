import {
  PRIMARY_AGENT_DIR_ENV_BY_KIND,
  SOURCE_AGENT_DIR_ENV_BY_KIND,
  type PiAgentKind
} from '../../../../shared/agent-launch/catalog/pi-agent-kind'
import { readSessionShellStartupEnvVar } from '../../../pty/shell-startup/shell-startup-env'
import { getAgentLaunchExecutableName } from '../../../../shared/agent-launch/startup/agent-command-line-intent'
import { AGENT_HOOK_RUNTIME_ENV_KEYS, TOPO_AGENT_SESSION_CALLER_ENV_KEYS } from './spawn-env-keys'
import {
  TOPO_HOST_CREDENTIAL_ENV_KEYS,
  PARENT_AGENT_SESSION_STAMP_ENV_KEYS
} from '../../../../shared/agent-launch/startup/parent-agent-session-env'

export function readEnvWithProcessFallback(
  baseEnv: Record<string, string>,
  key: string
): string | undefined {
  return baseEnv[key] ?? process.env[key]
}

export function resolvePiAgentSourceDir(
  baseEnv: Record<string, string>,
  kind: PiAgentKind
): string | undefined {
  const sourceKey = SOURCE_AGENT_DIR_ENV_BY_KIND[kind]
  const primaryKey = PRIMARY_AGENT_DIR_ENV_BY_KIND[kind]

  const sourceDir = readEnvWithProcessFallback(baseEnv, sourceKey)
  if (sourceDir) {
    return sourceDir
  }

  if (kind === 'prime-agent') {
    return (
      readEnvWithProcessFallback(baseEnv, primaryKey) ??
      readSessionShellStartupEnvVar(primaryKey, baseEnv)
    )
  }

  const overlayKey = kind === 'omp' ? 'TOPO_OMP_CODING_AGENT_DIR' : 'TOPO_PI_CODING_AGENT_DIR'
  const otherOverlayKey = kind === 'omp' ? 'TOPO_PI_CODING_AGENT_DIR' : 'TOPO_OMP_CODING_AGENT_DIR'

  const publicDir = readEnvWithProcessFallback(baseEnv, primaryKey)
  const ownOverlayDir = readEnvWithProcessFallback(baseEnv, overlayKey)
  const otherOverlayDir = readEnvWithProcessFallback(baseEnv, otherOverlayKey)
  // Source-less inherited overlays must not be mirrored into another agent's tree.
  if (publicDir && publicDir !== ownOverlayDir && publicDir !== otherOverlayDir) {
    return publicDir
  }

  return readSessionShellStartupEnvVar(primaryKey, baseEnv)
}

export function resolveScopedPiAgentSourceDir(
  baseEnv: Record<string, string>,
  kind: PiAgentKind
): string | undefined {
  return readEnvWithProcessFallback(baseEnv, SOURCE_AGENT_DIR_ENV_BY_KIND[kind])
}

export function clearPiAgentShadowEnv(baseEnv: Record<string, string>, kind: PiAgentKind): void {
  if (kind === 'omp') {
    delete baseEnv.TOPO_OMP_CODING_AGENT_DIR
    delete baseEnv.TOPO_OMP_SOURCE_AGENT_DIR
    delete baseEnv.TOPO_OMP_STATUS_EXTENSION
    return
  }
  if (kind === 'prime-agent') {
    delete baseEnv.TOPO_PRIME_AGENT_SOURCE_AGENT_DIR
    delete baseEnv.TOPO_PRIME_AGENT_STATUS_EXTENSION
    return
  }
  delete baseEnv.TOPO_PI_CODING_AGENT_DIR
  delete baseEnv.TOPO_PI_SOURCE_AGENT_DIR
}

export function exposePiManagedExtensionEnv(
  baseEnv: Record<string, string>,
  kind: PiAgentKind,
  managedEnv: Record<string, string>
): void {
  if (kind === 'omp') {
    delete baseEnv.TOPO_OMP_CODING_AGENT_DIR
    if (managedEnv.TOPO_OMP_SOURCE_AGENT_DIR) {
      baseEnv.TOPO_OMP_SOURCE_AGENT_DIR = managedEnv.TOPO_OMP_SOURCE_AGENT_DIR
    } else {
      delete baseEnv.TOPO_OMP_SOURCE_AGENT_DIR
    }
    if (managedEnv.TOPO_OMP_STATUS_EXTENSION) {
      baseEnv.TOPO_OMP_STATUS_EXTENSION = managedEnv.TOPO_OMP_STATUS_EXTENSION
    } else {
      delete baseEnv.TOPO_OMP_STATUS_EXTENSION
    }
    return
  }
  if (kind === 'prime-agent') {
    if (managedEnv.TOPO_PRIME_AGENT_SOURCE_AGENT_DIR) {
      baseEnv.TOPO_PRIME_AGENT_SOURCE_AGENT_DIR = managedEnv.TOPO_PRIME_AGENT_SOURCE_AGENT_DIR
    } else {
      delete baseEnv.TOPO_PRIME_AGENT_SOURCE_AGENT_DIR
    }
    return
  }
  delete baseEnv.TOPO_PI_CODING_AGENT_DIR
  if (managedEnv.TOPO_PI_SOURCE_AGENT_DIR) {
    baseEnv.TOPO_PI_SOURCE_AGENT_DIR = managedEnv.TOPO_PI_SOURCE_AGENT_DIR
  } else {
    delete baseEnv.TOPO_PI_SOURCE_AGENT_DIR
  }
}

export function mergePtyEnvDeletions(
  existingKeys: string[] | undefined,
  ...additionalKeyGroups: readonly (readonly string[])[]
): string[] | undefined {
  if (!existingKeys && additionalKeyGroups.every((keys) => keys.length === 0)) {
    return undefined
  }
  return Array.from(new Set([...(existingKeys ?? []), ...additionalKeyGroups.flat()]))
}

export function removeCodexHomeDeletionRequests(keys: string[] | undefined): string[] | undefined {
  // Resume provenance selects the home; late deletions must not fall back to current account.
  const filtered = keys?.filter((key) => key !== 'CODEX_HOME' && key !== 'TOPO_CODEX_HOME')
  return filtered?.length ? filtered : undefined
}

export function getInheritedAgentHookEnvKeysToDelete(
  spawnEnv: Record<string, string> | undefined
): string[] {
  const env = spawnEnv ?? {}
  // Providers later merge ambient env; delete stale hooks without removing freshly injected coordinates.
  return [
    ...AGENT_HOOK_RUNTIME_ENV_KEYS,
    'TOPO_CLAUDE_AGENT_VIEW_PLUGIN_DIR',
    'TOPO_CLAUDE_CONFIG_DIR',
    'TOPO_OPENCODE_AGENT',
    'TOPO_OPENCODE_CONFIG_DIR',
    'TOPO_OPENCODE_SOURCE_CONFIG_DIR',
    'TOPO_MIMOCODE_CONFIG_DIR',
    'TOPO_MIMOCODE_SOURCE_CONFIG_DIR'
  ].filter((key) => env[key] === undefined)
}

export function getInheritedAgentSessionStampEnvKeysToDelete(
  spawnEnv: Record<string, string> | undefined
): string[] {
  const env = spawnEnv ?? {}
  // Explicit nested-agent stamps survive; structured-session caller keys never belong to terminal panes.
  return [
    ...PARENT_AGENT_SESSION_STAMP_ENV_KEYS.filter((key) => env[key] === undefined),
    ...TOPO_HOST_CREDENTIAL_ENV_KEYS.filter((key) => env[key] === undefined),
    ...TOPO_AGENT_SESSION_CALLER_ENV_KEYS,
    // A pane is never a Claude background job; an inherited job dir would silence its agent hooks.
    'CLAUDE_JOB_DIR'
  ]
}

export function isMimoLaunchCommand(launchCommand: string | undefined): boolean {
  return getAgentLaunchExecutableName(launchCommand) === 'mimo'
}

/** Call after the overlay env is restored: an explicit pane value wins over inherited markers. */
export function resolveMimocodeSourceConfigDir(
  baseEnv: Record<string, string>,
  inheritedEnv: NodeJS.ProcessEnv = process.env
): string | undefined {
  if (baseEnv.MIMOCODE_CONFIG_DIR) {
    return baseEnv.MIMOCODE_CONFIG_DIR
  }
  if (inheritedEnv.TOPO_MIMOCODE_SOURCE_CONFIG_DIR) {
    return inheritedEnv.TOPO_MIMOCODE_SOURCE_CONFIG_DIR
  }
  const configDir = inheritedEnv.MIMOCODE_CONFIG_DIR
  return configDir && configDir === inheritedEnv.TOPO_MIMOCODE_CONFIG_DIR ? undefined : configDir
}

export function resolveOpenCodeSourceConfigDir(
  baseEnv: Record<string, string>,
  inheritedEnv: NodeJS.ProcessEnv = process.env
): string | undefined {
  const configDir = baseEnv.OPENCODE_CONFIG_DIR ?? inheritedEnv.OPENCODE_CONFIG_DIR
  const topoConfigDir = baseEnv.TOPO_OPENCODE_CONFIG_DIR ?? inheritedEnv.TOPO_OPENCODE_CONFIG_DIR
  if (configDir && topoConfigDir && configDir !== topoConfigDir) {
    return configDir
  }
  const sourceDir =
    baseEnv.TOPO_OPENCODE_SOURCE_CONFIG_DIR ?? inheritedEnv.TOPO_OPENCODE_SOURCE_CONFIG_DIR
  if (sourceDir) {
    return sourceDir
  }

  // Matching public/private paths identify Topo-owned state, not user config to mirror into child Topos.
  if (configDir && topoConfigDir && configDir === topoConfigDir) {
    return undefined
  }

  return configDir ?? readSessionShellStartupEnvVar('OPENCODE_CONFIG_DIR', baseEnv)
}
