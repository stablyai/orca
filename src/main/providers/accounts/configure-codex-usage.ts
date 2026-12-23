import type { Store } from '../../persistence/loading-store/store'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import type { CodexRuntimeHomeService } from '../../codex-accounts/runtime-home-service'
import { getInitialCodexRateLimitTarget } from '../../rate-limits/providers/codex/codex-rate-limit-target'
import { resolveTuiAgentLaunchEnv } from '../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { hasExplicitTuiLaunchCommand } from '../../../shared/agent-launch/startup/tui-agent-launch-command-override'
import { resolveCodexRateLimitHomeUnlessStopped } from '../../rate-limits/providers/codex/codex-rate-limit-wsl-home-gate'

export function configureCodexUsage(
  rateLimits: RateLimitService,
  store: Pick<Store, 'getSettings' | 'runDurableMutation'>,
  codexRuntimeHome: Pick<CodexRuntimeHomeService, 'prepareForRateLimitFetch'>
): void {
  // Background quota polls must not boot stopped distros; user-driven resets may prepare them.
  rateLimits.setCodexHomePathResolver((target) =>
    resolveCodexRateLimitHomeUnlessStopped(codexRuntimeHome, target)
  )
  rateLimits.setCodexHostCommandResolver(async (signal) => {
    // Read behind pending launch edits so a failed save rolls back first.
    const settings = await store.runDurableMutation(() => ({
      value: store.getSettings(),
      persist: false
    }))
    signal?.throwIfAborted()
    if (!hasExplicitTuiLaunchCommand(settings, 'codex')) {
      return null
    }
    const { resolveStructuredAgentCommandAsync } =
      await import('../../native-chat/agent-launch/structured-agent-command-resolution')
    const command = await resolveStructuredAgentCommandAsync('codex', settings, { signal })
    return { ...command, env: resolveTuiAgentLaunchEnv('codex', settings) }
  })
  rateLimits.setCodexFetchTarget(getInitialCodexRateLimitTarget(store.getSettings()))
}
