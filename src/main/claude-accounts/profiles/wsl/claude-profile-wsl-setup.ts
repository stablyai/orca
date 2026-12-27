import { WSL_CLAUDE_PROFILE_HELPER_FILENAME } from '../../../../shared/remote-runtime/orcad-distribution/remote-bundle-artifacts'
import { runWslGuestNodeHelper } from '../../../wsl/execution/wsl-guest-node-helper'

/** Run guest setup with the pinned Node runtime. */
export async function runWslClaudeProfileSetup(
  distro: string,
  home: string,
  accountId: string,
  /** Background only: refuses each step once the distro stopped. */
  requireRunning?: () => Promise<void>
): Promise<void> {
  // Successful setup is silent; warnings produce a report and refusal exits nonzero.
  const report = await runWslGuestNodeHelper({
    distro,
    helperFilename: WSL_CLAUDE_PROFILE_HELPER_FILENAME,
    helperLabel: 'Claude account',
    helperArgs: [home, distro, accountId],
    requireRunning,
    timeoutMs: 120_000,
    // Exit 2 refuses the account's folder before any change.
    task: { name: 'claude-profile', answered: (code) => code === 0 || code === 2 }
  })
  if (report) {
    console.warn('[claude-profile] WSL account setup was incomplete:', report)
  }
}
