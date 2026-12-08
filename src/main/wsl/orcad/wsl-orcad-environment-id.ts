import { wslDistroHolderKey } from '../discovery/wsl-distro-holder-record'
import type { WslOrcadHostTarget } from './wsl-orcad-host-target'

const WSL_ORCAD_ENVIRONMENT_ID_PREFIX = 'wsl:'

/** Every registered WSL host's environment id. */
export function defaultWslOrcadEnvironmentId(distro: string): string {
  return `${WSL_ORCAD_ENVIRONMENT_ID_PREFIX}${wslDistroHolderKey(distro)}`
}

/** Synchronous, for callers that only hold an environment id. */
export function isWslOrcadEnvironmentId(environmentId: string): boolean {
  return environmentId.startsWith(WSL_ORCAD_ENVIRONMENT_ID_PREFIX)
}

/** The deploy target for a distro; an explicit environment id or label wins. */
export function wslOrcadHostTarget(
  distro: string,
  options: { environmentId?: string; label?: string }
): WslOrcadHostTarget {
  return {
    kind: 'wsl',
    id: options.environmentId ?? defaultWslOrcadEnvironmentId(distro),
    distro,
    label: options.label ?? distro
  }
}
