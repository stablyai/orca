import {
  isAgentHookWriteAllowed,
  readAgentHookAdmissionPhase,
  type AgentHookWriteSettings
} from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { pendingAgentHookBirthProof } from '../../../agent-hooks/installation/agent-hook-birth-proof'
import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import { isAgentStatusHooksEnabledForAgent } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { probeRecentClaudeCliVersion } from '../../../claude/cli-capabilities/claude-hook-event-versions'
import { resolveClaudeCommand } from '../../../codex-cli/command'
import { runClaudeProfileSetupInWorker } from '../setup/claude-profile-setup-worker'
import { existsSync } from 'node:fs'
import { removeClaudeAccountFolder } from '../../sign-in/claude-account-folder'
import { claudeProfileMarkerPath, type ClaudeProfileDescriptor } from '../claude-profile-paths'
import type { ClaudeProfileSetupReport } from '../setup/claude-profile-setup'
import { claudeProfileSetupFailed } from './claude-profile-launch-errors'
import { isDirectory } from '../claude-profile-homes'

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

export type ClaudeProfileHookSettings = NonNullable<AgentHookWriteSettings>
export type RunSetup = typeof runClaudeProfileSetupInWorker

export class ClaudeProfileSetup {
  // Shared only by admitted native workers so a settings change can revoke synchronous writes.
  private hookPermission?: Uint8Array

  updateHookPermission(settings: AgentHookWriteSettings): void {
    if (this.hookPermission) {
      Atomics.store(this.hookPermission, 0, Number(isAgentHookWriteAllowed(settings, 'claude')))
    }
  }

  async run(
    profile: ClaudeProfileDescriptor,
    args: { dataRoot: string; getSettings: () => AgentHookWriteSettings; runSetup?: RunSetup },
    envReady: Promise<unknown>,
    router: { readonly userHome: string; userConfigDir(): string | undefined }
  ): Promise<ClaudeProfileSetupReport> {
    const proof = pendingAgentHookBirthProof()
    await (proof ? Promise.all([envReady, proof]) : envReady)
    const settings = args.getSettings()
    const hooks =
      isAgentStatusHooksEnabledForAgent(settings, 'claude') &&
      isAgentHookWriteAllowed(settings, 'claude')
    const claudeVersion = hooks ? await probeRecentClaudeCliVersion(resolveClaudeCommand()) : null
    if (readAgentHookAdmissionPhase(settings) !== null) {
      this.hookPermission ??= new Uint8Array(new SharedArrayBuffer(1))
      this.updateHookPermission(hooks ? args.getSettings() : settings)
    }
    const report = await (args.runSetup ?? runClaudeProfileSetupInWorker)({
      dataRoot: args.dataRoot,
      profile,
      userHome: router.userHome,
      userConfigDir: router.userConfigDir(),
      hooks,
      ...(this.hookPermission ? { hookPermission: this.hookPermission } : {}),
      claudeVersion: claudeVersion ?? undefined
    })
    if (
      report.outcome === 'prepared' &&
      (!this.hookPermission || Atomics.load(this.hookPermission, 0))
    ) {
      await getClaudeAgentViewService(args.dataRoot).prepareProfile(profile.home)
    }
    if (report.outcome === 'refused' || report.warnings.length > 0) {
      console.warn('[claude-profile] Account setup was incomplete:', report)
    }
    return report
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
