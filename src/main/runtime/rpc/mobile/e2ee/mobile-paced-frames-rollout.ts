import { getAppEnvironment, hasAppEnvironment } from '#shared/app-lifecycle/app-environment'
import {
  latestRolloutConfig,
  loadCachedRolloutConfig,
  parseRolloutConfig,
  resolveRolloutFlag,
  rolloutInstallId,
  type RolloutConfig
} from '../../../../updater/rollout/rollout-flags'

let savedFlagsRead = false
let forwarded: RolloutConfig | null = null
let resolved: { config: RolloutConfig | null; installId: string | null; enabled: boolean } | null =
  null

/** Settles even when the file is missing or unreadable. */
export async function loadPacedFramesRollout(): Promise<void> {
  if (hasAppEnvironment()) {
    await loadCachedRolloutConfig()
    savedFlagsRead = true
  }
}

/** The newest entry, for a backend process that doesn't poll the block itself. */
export function latestPacedFramesEntry(): unknown {
  return latestRolloutConfig()?.['mobile-paced-frames'] ?? null
}

/** The entry main forwarded; anything unreadable leaves the flag off. */
export function acceptForwardedPacedFramesEntry(entry: unknown): void {
  forwarded = parseRolloutConfig({
    rollout: { version: 1, flags: { 'mobile-paced-frames': entry } }
  })
}

/** One host's own choice, over the flag: '1' never sends parts, '0' always does. */
function pacedFramesOverride(): boolean | null {
  const disable = process.env.ORCA_DISABLE_MOBILE_PACED_FRAMES
  return disable === '1' ? false : disable === '0' ? true : null
}

/**
 * Null until the saved flags are read. The desktop app and its `--serve` mode poll the rollout block;
 * the standalone server doesn't, so it stays off unless its environment variable says otherwise.
 */
export function pacedFramesEnabled(): boolean | null {
  const override = pacedFramesOverride()
  if (override !== null || !hasAppEnvironment()) {
    return override ?? false
  }
  return savedFlagsRead ? resolvePacedFramesFlag() : null
}

/** Asked per frame, and a percentage costs a hash, so it is worked out once per block. */
function resolvePacedFramesFlag(): boolean {
  const config = forwarded ?? latestRolloutConfig()
  const installId = rolloutInstallId()
  if (resolved?.config !== config || resolved.installId !== installId) {
    const appVersion = getAppEnvironment().getVersion()
    const enabled = resolveRolloutFlag('mobile-paced-frames', { config, appVersion, installId })
    resolved = { config, installId, enabled }
  }
  return resolved.enabled
}
