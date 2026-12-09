import { homedir } from 'node:os'
import { join, win32 as pathWin32 } from 'node:path'
import { parseWslUncPath } from '../../shared/file-access/wsl-paths'
import type { LocalAccountRuntimeTarget } from '../../shared/agent-accounts/local-account-runtime'
import { getWslHomeAsync } from '../wsl/discovery/distro-catalog'
import { isWslDistroRunning } from '../wsl/discovery/wsl-background-distro-gate'
import { resolveWslDefaultDistro } from '../wsl/discovery/wsl-default-distro'

export type KimiHomeResolution = LocalAccountRuntimeTarget & {
  /** null when the distro is missing or stopped, or its home could not be probed. */
  path: string | null
}

// Match CLI KIMI_CODE_HOME resolution.
export function getHostKimiHome(): string {
  return process.env.KIMI_CODE_HOME?.trim() || join(homedir(), '.kimi-code')
}

/** Use async WSL probes on quota polls to avoid blocking Electron; WSL paths are UNC. */
export async function resolveKimiHome(
  target: LocalAccountRuntimeTarget,
  platform: NodeJS.Platform = process.platform
): Promise<KimiHomeResolution> {
  if (target.runtime !== 'wsl' || platform !== 'win32') {
    return { runtime: 'host', wslDistro: null, path: getHostKimiHome() }
  }
  const distro = target.wslDistro?.trim() || (await defaultWslDistro())
  if (!distro) {
    return { runtime: 'wsl', wslDistro: null, path: null }
  }
  // Background quota polling must not start stopped distros.
  if (!(await isWslDistroRunning(distro))) {
    return { runtime: 'wsl', wslDistro: distro, path: null }
  }
  const home = await getWslHomeAsync(distro)
  // KIMI_CODE_HOME describes the Windows host process, never the distro's home.
  return { runtime: 'wsl', wslDistro: distro, path: home ? joinKimiHome(home) : null }
}

async function defaultWslDistro(): Promise<string | null> {
  const distro = await resolveWslDefaultDistro()
  return typeof distro === 'string' ? distro : null
}

function joinKimiHome(home: string): string {
  return parseWslUncPath(home) ? pathWin32.join(home, '.kimi-code') : join(home, '.kimi-code')
}
