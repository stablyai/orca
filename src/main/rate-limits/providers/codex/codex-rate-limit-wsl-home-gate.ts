import type { CodexAccountSelectionTarget } from '#shared/agent-accounts/codex/codex-selection-lane'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import type { CodexRateLimitHomeResolution } from '../../../codex-accounts/runtime-home/runtime-home-service-types'
import { resolveWslDefaultDistro } from '../../../wsl/discovery/wsl-default-distro'
import { stoppedWslUsageReason } from '../../../wsl/discovery/wsl-stopped-usage-read'

type CodexRateLimitHomeSource = {
  prepareForRateLimitFetch: (
    target?: CodexAccountSelectionTarget,
    pinnedWslDistro?: string
  ) => CodexRateLimitHomeResolution | Promise<CodexRateLimitHomeResolution>
}

type WslHomeGateDeps = {
  defaultDistro: () => Promise<string | null>
  stoppedReason: (distro: string) => Promise<string | null>
}

const defaultDeps: WslHomeGateDeps = {
  // The exec gate's default (registry, then `--list`), so a set-default can't split them.
  defaultDistro: async () => {
    const distro = await resolveWslDefaultDistro()
    return typeof distro === 'string' ? distro : null
  },
  stoppedReason: (distro) => stoppedWslUsageReason(distro)
}

/**
 * A background quota poll never starts a stopped distro. The distro is resolved once, gated,
 * then pinned for the home lookup, so the probe can't run in a distro it didn't read.
 */
export async function resolveCodexRateLimitHomeUnlessStopped(
  source: CodexRateLimitHomeSource,
  target: CodexAccountSelectionTarget | undefined,
  deps: WslHomeGateDeps = defaultDeps
): Promise<CodexRateLimitHomeResolution> {
  if (target?.runtime !== 'wsl') {
    return source.prepareForRateLimitFetch(target)
  }
  if (process.platform !== 'win32') {
    return { kind: 'skip' }
  }
  const distro = target.wslDistro?.trim() || (await deps.defaultDistro())
  if (!distro) {
    return { kind: 'skip' }
  }
  const stoppedReason = await deps.stoppedReason(distro)
  if (stoppedReason) {
    return { kind: 'skip', stoppedReason }
  }
  const resolution = await source.prepareForRateLimitFetch(target, distro)
  const home = resolution.kind === 'ready' && resolution.codexHomePath
  const homeDistro = home ? parseWslUncPath(home)?.distro : undefined
  // A home in another distro would boot that one: it was never read.
  return homeDistro && homeDistro.toLowerCase() !== distro.toLowerCase()
    ? { kind: 'skip' }
    : resolution
}
