import { existsSync } from 'node:fs'
import {
  isAgentHookInstallAllowed,
  type AgentHookConsentGlobalSettings
} from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { isAgentStatusHooksEnabledForAgent } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { joinPendingAgentHookBirthProof } from '../../../agent-hooks/installation/agent-hook-birth-proof'
import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import { probeRecentClaudeCliVersion } from '../../../claude/cli-capabilities/claude-hook-event-versions'
import { removeClaudeAccountFolder } from '../../sign-in/claude-account-folder'
import { claudeProfileMarkerPath, type ClaudeProfileDescriptor } from '../claude-profile-paths'
import type { ClaudeProfileSetupReport } from '../setup/claude-profile-setup'
import type { ClaudeProfileSetupJob } from '../setup/claude-profile-setup-worker'
import { claudeProfileSetupFailed } from './claude-profile-launch-errors'
import { isDirectory } from '../claude-profile-homes'

type ClaudeProfileSetupSettings = Pick<
  GlobalSettings,
  'agentStatusHooksEnabled' | 'disabledTuiAgents'
> &
  AgentHookConsentGlobalSettings

/** First construction requires setup; a prepared profile keeps its existing bounded refresh behavior. */
export async function prepareClaudeProfileForLaunch(
  profile: ClaudeProfileDescriptor,
  setUp: (profile: ClaudeProfileDescriptor) => Promise<ClaudeProfileSetupReport>,
  waitMs = 5_000
): Promise<void> {
  if (!isDirectory(profile.home) || !existsSync(claudeProfileMarkerPath(profile))) {
    const report = await setUp(profile).catch(() => null)
    if (report?.outcome !== 'prepared') {
      throw claudeProfileSetupFailed()
    }
    return
  }
  const refresh = setUp(profile).catch((error: unknown) => {
    console.warn('[claude-profile] Account refresh failed:', error)
  })
  await Promise.race([refresh, new Promise((resolve) => setTimeout(resolve, waitMs).unref())])
}

/** Run account setup in a worker, gating hook installation and Agent View on consent. */
export async function runClaudeProfileSetup(args: {
  profile: ClaudeProfileDescriptor
  dataRoot: string
  userHome: () => string
  userConfigDir: () => string | undefined
  envReady: Promise<unknown>
  removalWait: () => Promise<void> | undefined
  getSettings: () => ClaudeProfileSetupSettings
  resolveCommand: () => string
  runSetup: (job: ClaudeProfileSetupJob) => Promise<ClaudeProfileSetupReport>
  invalidateAccountHomes: () => void
}): Promise<ClaudeProfileSetupReport> {
  await args.removalWait()?.catch(() => {})
  // Wait for both login-shell env and any new-profile check before reading hook settings.
  await joinPendingAgentHookBirthProof(args.envReady)
  const settings = args.getSettings()
  const hookAllowed = isAgentHookInstallAllowed(settings, 'claude')
  const hooks = hookAllowed && isAgentStatusHooksEnabledForAgent(settings, 'claude')
  const claudeVersion = hooks ? await probeRecentClaudeCliVersion(args.resolveCommand()) : null
  try {
    const report = await args.runSetup({
      dataRoot: args.dataRoot,
      profile: args.profile,
      userHome: args.userHome(),
      userConfigDir: args.userConfigDir(),
      hooks,
      claudeVersion: claudeVersion ?? undefined,
      ...(!hookAllowed ? { excludeManagedHooks: true } : {})
    })
    if (report.outcome === 'prepared' && hookAllowed) {
      await getClaudeAgentViewService(args.dataRoot).prepareProfile(args.profile.home)
    }
    if (report.outcome === 'refused' || report.warnings.length > 0) {
      console.warn('[claude-profile] Account setup was incomplete:', report)
    }
    return report
  } finally {
    args.invalidateAccountHomes()
  }
}

/** Serialize account removal against in-flight setup and concurrent removals for the same account. */
export function createAccountRemovalLock() {
  const removals = new Map<string, Promise<void>>()
  return {
    wait: (accountId: string): Promise<void> | undefined => removals.get(accountId),
    async remove(
      dataRoot: string,
      accountId: string,
      setups: ReadonlyMap<string, Promise<unknown>>,
      homesCache: { invalidateAccountHomes: () => void }
    ): Promise<void> {
      const previous = removals.get(accountId)
      const pendingSetup = setups.get(accountId)
      const run = (async () => {
        await previous?.catch(() => {})
        await pendingSetup?.catch(() => {})
        try {
          await removeClaudeAccountFolder(dataRoot, accountId)
        } finally {
          homesCache.invalidateAccountHomes()
        }
      })()
      removals.set(accountId, run)
      try {
        await run
      } finally {
        if (removals.get(accountId) === run) {
          removals.delete(accountId)
        }
      }
    }
  }
}
