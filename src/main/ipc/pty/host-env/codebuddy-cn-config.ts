import { join, posix } from 'node:path'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { addWslEnvKeys } from '../../../../shared/shell/wsl/wsl-env'
import { resolveStructuredEnvAccountHomePath } from '../../../runtime/agent-session/environment/structured-agent-account-home'
import { getCachedWslDistros } from '../../../wsl/discovery/distro-catalog'
import { resolveWslDefaultDistro } from '../../../wsl/discovery/wsl-default-distro'
import { getCachedWslHome } from '../../../wsl/discovery/wsl-home-cache'
import { wslHomeUnlessStopped } from '../../../wsl/discovery/wsl-home-unless-stopped'
import type { BuildPtyHostEnvOptions } from './types'

function normalizeWslGuestHome(
  home: string | null | undefined,
  distro: string | null | undefined
): string | null {
  const trimmed = home?.trim()
  if (!trimmed) {
    return null
  }
  const unc = parseWslUncPath(trimmed)
  if (unc) {
    if (distro && unc.distro.toLowerCase() !== distro.toLowerCase()) {
      return null
    }
    return posix.resolve(unc.linuxPath)
  }
  return trimmed.startsWith('/') && !trimmed.startsWith('//') ? posix.resolve(trimmed) : null
}

function normalizeWslGuestConfigOverride(
  value: string | null | undefined,
  distro: string | null | undefined,
  guestHome: string | null
): string | null {
  const trimmed = value?.trim()
  if (!trimmed) {
    return null
  }
  const unc = parseWslUncPath(trimmed)
  if (unc) {
    if (distro && unc.distro.toLowerCase() !== distro.toLowerCase()) {
      return null
    }
    return posix.resolve(unc.linuxPath)
  }
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return posix.resolve(trimmed)
  }
  if (guestHome && (trimmed === '~' || trimmed.startsWith('~/'))) {
    return trimmed === '~' ? guestHome : posix.join(guestHome, trimmed.slice(2))
  }
  return null
}

function resolveCachedWslGuestHome(distro: string | null | undefined): string | null {
  const targetDistro = distro?.trim() || getCachedWslDistros()?.[0] || null
  if (!targetDistro) {
    return null
  }
  return normalizeWslGuestHome(getCachedWslHome(targetDistro), targetDistro)
}

/** Resolve the WSL guest home asynchronously for CodeBuddy CN launches while respecting stopped-distro gates. */
export async function resolveCodeBuddyCnWslGuestHome(
  opts: Pick<BuildPtyHostEnvOptions, 'launchAgent' | 'isWsl' | 'wslDistro'>
): Promise<string | null> {
  if (opts.launchAgent !== 'codebuddy-cn' || !opts.isWsl) {
    return null
  }
  const resolved = opts.wslDistro?.trim() || (await resolveWslDefaultDistro())
  const targetDistro = typeof resolved === 'string' ? resolved : null
  if (!targetDistro) {
    return null
  }
  return normalizeWslGuestHome(await wslHomeUnlessStopped(targetDistro), targetDistro)
}

// CodeBuddy CN shares the `codebuddy` binary; point terminal launches at its isolated config dir.
export function applyCodeBuddyCnTerminalEnv(
  baseEnv: Record<string, string>,
  opts: Pick<BuildPtyHostEnvOptions, 'launchAgent' | 'isWsl' | 'wslDistro' | 'wslGuestHome'>
): void {
  if (opts.launchAgent !== 'codebuddy-cn') {
    return
  }
  if (opts.isWsl) {
    const guestHome =
      opts.wslGuestHome !== undefined
        ? normalizeWslGuestHome(opts.wslGuestHome, opts.wslDistro)
        : resolveCachedWslGuestHome(opts.wslDistro)
    const configuredOverride =
      baseEnv.CODEBUDDY_CN_CONFIG_DIR ?? process.env.CODEBUDDY_CN_CONFIG_DIR
    const targetConfigDir =
      normalizeWslGuestConfigOverride(configuredOverride, opts.wslDistro, guestHome) ??
      (guestHome ? posix.join(guestHome, '.codebuddy-cn') : null)
    if (targetConfigDir) {
      baseEnv.CODEBUDDY_CONFIG_DIR = targetConfigDir
      addWslEnvKeys(baseEnv, ['CODEBUDDY_CONFIG_DIR/u'])
    } else {
      delete baseEnv.CODEBUDDY_CONFIG_DIR
    }
    return
  }
  baseEnv.CODEBUDDY_CONFIG_DIR = resolveStructuredEnvAccountHomePath({
    launchEnv: baseEnv,
    variable: 'CODEBUDDY_CN_CONFIG_DIR',
    defaultPath: (homePath) => join(homePath, '.codebuddy-cn')
  })
}
