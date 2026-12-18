import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { RateLimitService } from './rate-limit-service'
import { getInitialClaudeRateLimitTarget } from '../providers/claude/claude-rate-limit-target'
import { getInitialCodexRateLimitTarget } from '../providers/codex/codex-rate-limit-target'
import {
  localAccountRuntimeTargetKey,
  resolveLocalAccountUsageTarget
} from '../../../shared/agent-accounts/local-account-runtime'

type AccountRuntimeRateLimitService = Pick<
  RateLimitService,
  | 'getAccountFetchTargets'
  | 'refreshClaudeForTarget'
  | 'refreshCodexForTarget'
  | 'refreshLocalUsageTarget'
>

type RuntimeTarget = {
  runtime?: 'host' | 'wsl'
  wslDistro?: string | null
}

export function createAccountRuntimeTargetSettingsSync(
  rateLimits: AccountRuntimeRateLimitService,
  initialSettings: GlobalSettings,
  platform: NodeJS.Platform = process.platform
): (updates: Partial<GlobalSettings>, settings: GlobalSettings) => Promise<void> {
  let settingsTargets = getSettingsTargets(initialSettings, platform)

  return async (updates, settings): Promise<void> => {
    if (!containsAccountRuntimeTargetUpdate(updates)) {
      return
    }

    const nextSettingsTargets = getSettingsTargets(settings, platform)
    const claudePolicyChanged = !isSameTarget(settingsTargets.claude, nextSettingsTargets.claude)
    const codexPolicyChanged = !isSameTarget(settingsTargets.codex, nextSettingsTargets.codex)
    const usageTargetChanged =
      localAccountRuntimeTargetKey(settingsTargets.usage) !==
      localAccountRuntimeTargetKey(nextSettingsTargets.usage)
    settingsTargets = nextSettingsTargets
    if (!claudePolicyChanged && !codexPolicyChanged && !usageTargetChanged) {
      return
    }

    const current = rateLimits.getAccountFetchTargets()
    const refreshes: Promise<unknown>[] = []
    if (claudePolicyChanged && !isSameTarget(current.claude, nextSettingsTargets.claude)) {
      refreshes.push(rateLimits.refreshClaudeForTarget(nextSettingsTargets.claude))
    }
    if (codexPolicyChanged && !isSameTarget(current.codex, nextSettingsTargets.codex)) {
      refreshes.push(rateLimits.refreshCodexForTarget(nextSettingsTargets.codex))
    }

    // Kimi and Antigravity follow the local usage runtime target.
    if (usageTargetChanged) {
      refreshes.push(rateLimits.refreshLocalUsageTarget(nextSettingsTargets.usage))
    }
    await Promise.all(refreshes)
  }
}

function getSettingsTargets(settings: GlobalSettings, platform: NodeJS.Platform) {
  return {
    claude: getInitialClaudeRateLimitTarget(settings, platform),
    codex: getInitialCodexRateLimitTarget(settings, platform),
    usage: resolveLocalAccountUsageTarget(settings, platform)
  }
}

function containsAccountRuntimeTargetUpdate(updates: Partial<GlobalSettings>): boolean {
  return (
    'localAccountRuntime' in updates ||
    'localAccountWslDistro' in updates ||
    'localWindowsRuntimeDefault' in updates
  )
}

function isSameTarget(current: RuntimeTarget, next: RuntimeTarget): boolean {
  return (
    (current.runtime ?? 'host') === (next.runtime ?? 'host') &&
    (current.wslDistro ?? null) === (next.wslDistro ?? null)
  )
}
