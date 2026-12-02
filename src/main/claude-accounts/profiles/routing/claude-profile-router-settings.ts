import { isAgentStatusHooksEnabledForAgent } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { probeRecentClaudeCliVersion } from '../../../claude/cli-capabilities/claude-hook-event-versions'
import { resolveClaudeCommandAsync } from '../../../codex-cli/command'
import type { ClaudeProfileDescriptor } from '../claude-profile-paths'
import { openClaudeProfileSettingsSessionInWorker } from '../setup/claude-profile-setup-worker'
import type { ClaudeProfileRouterSettings } from './claude-profile-router'
import type { ClaudeProfileAccountSetups } from './claude-profile-account-setups'
import { ClaudeProfileSettingsPropagation } from './claude-profile-settings-propagation'
import type { ClaudeProfileSettingsResult } from './claude-profile-settings-waiters'

/** The installed Claude's version for its hook plan, without blocking main. */
export async function probeClaudeVersion(): Promise<string | undefined> {
  return (await probeRecentClaudeCliVersion(await resolveClaudeCommandAsync())) ?? undefined
}

/** Settings propagation for the router's host accounts and System default. */
export function createClaudeProfileSettingsPropagation(
  router: {
    readonly userHome: string
    userConfigDir: () => string | undefined
  },
  args: {
    getSettings: () => ClaudeProfileRouterSettings
    dataRoot: string
    openSettingsSession?: typeof openClaudeProfileSettingsSessionInWorker
  },
  ready: Promise<unknown>,
  describe: (accountId: string) => ClaudeProfileDescriptor
): ClaudeProfileSettingsPropagation {
  return new ClaudeProfileSettingsPropagation({
    ready,
    dataRoot: args.dataRoot,
    userHome: () => router.userHome,
    userConfigDir: () => router.userConfigDir(),
    accountIds: () =>
      args
        .getSettings()
        .claudeManagedAccounts.filter((account) => account.managedAuthRuntime !== 'wsl')
        .map((account) => account.id),
    describe,
    hooksEnabled: () => isAgentStatusHooksEnabledForAgent(args.getSettings(), 'claude'),
    claudeVersion: probeClaudeVersion,
    openSession: args.openSettingsSession ?? openClaudeProfileSettingsSessionInWorker
  })
}

export function logSettingsResult(result: ClaudeProfileSettingsResult): void {
  if (!result || result.warnings.length > 0) {
    console.warn('[claude-profile] Account settings sync was incomplete:', result)
  }
}

/** Runs `remove` once the account's setup and settings writes have stopped. */
export async function removeClaudeAccountWhileSettingsStopped(
  settings: ClaudeProfileSettingsPropagation,
  setups: Pick<ClaudeProfileAccountSetups, 'inFlight'>,
  accountId: string,
  remove: () => Promise<void>
): Promise<void> {
  const stopped = settings.beginRemoval(accountId)
  try {
    await setups.inFlight(accountId)?.catch(() => {})
    await stopped
    await remove()
  } finally {
    settings.endRemoval(accountId)
  }
}
