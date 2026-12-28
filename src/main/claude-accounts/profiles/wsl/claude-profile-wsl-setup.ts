import { WSL_CLAUDE_PROFILE_HELPER_FILENAME } from '#shared/remote-runtime/orcad-distribution/remote-bundle-artifacts'
import { isPlainRecord } from '#shared/validation/plain-record'
import { runWslGuestNodeHelper } from '../../../wsl/execution/wsl-guest-node-helper'

/** Auth can proceed after a settings warning, but hook setup must retry next launch. */
export async function runWslClaudeProfileSetup(
  distro: string,
  home: string,
  accountId: string,
  /** Background only: refuses each step once the distro stopped. */
  requireRunning?: () => Promise<void>
): Promise<boolean> {
  // Successful setup is silent; warnings produce a report and refusal exits nonzero.
  const report = await runWslGuestNodeHelper({
    distro,
    helperFilename: WSL_CLAUDE_PROFILE_HELPER_FILENAME,
    helperLabel: 'Claude account',
    helperArgs: [home, distro, accountId],
    requireRunning,
    timeoutMs: 120_000
  })
  if (!report) {
    return true
  }
  console.warn('[claude-profile] WSL account setup was incomplete:', report)
  try {
    const result: unknown = JSON.parse(report)
    if (isPlainRecord(result) && isPlainRecord(result.surfaces)) {
      const settings = result.surfaces['settings.json']
      return settings === 'synced' || settings === 'unchanged'
    }
  } catch {
    // A partial report cannot establish that this account received the hooks.
  }
  return false
}
