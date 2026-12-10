/**
 * A Stage 2 switch for QA on prerelease builds, set in the launch environment. It replaces the
 * cached policy and this run's confirming download, so a tester needs no published policy; a
 * download that narrows still applies, so the kill switch can be tested with it. Never read on a
 * stable build or one whose version has no channel, so it can't reach users' installs.
 */
import type { WslHostsAutoMove } from '../../../shared/remote-runtime/wsl-hosts/wsl-hosts-policy'
import { releaseAssetPolicyChannelForAppVersion } from '../../remote-policies/release-asset-policy-live-update'

export const WSL_MOVE_AUTO_MOVE_QA_ENV = 'ORCA_QA_WSL_AUTO_MOVE_STAGE2'

/** `on`, `off`, or a percent 0–100; null when unset, unreadable, or not allowed on this build. */
export function wslMoveAutoMoveQaOverride(
  env: Readonly<Record<string, string | undefined>>,
  appVersion: string
): WslHostsAutoMove | null {
  const value = env[WSL_MOVE_AUTO_MOVE_QA_ENV]?.trim().toLowerCase()
  if (!value || releaseAssetPolicyChannelForAppVersion(appVersion) !== 'next') {
    return null
  }
  if (value === 'on') {
    return true
  }
  if (value === 'off') {
    return false
  }
  const percent = /^\d{1,3}$/.test(value) ? Number(value) : Number.NaN
  return percent >= 0 && percent <= 100 ? percent : null
}
