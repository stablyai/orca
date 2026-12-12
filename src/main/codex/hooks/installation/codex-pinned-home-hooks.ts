import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { isAgentStatusHooksEnabledForAgent } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { codexHookService } from './hook-service'

/**
 * A launch pinned to its own Codex home (a lent login, a worker's account) skips the selected-home
 * preparation that installs Orca's hooks. Without them Orca never learns the conversation, so the
 * worker can neither be followed nor moved; a failure here only warns, Codex still starts.
 */
export async function prepareCodexHooksForPinnedHome(
  home: string,
  getSettings: () => GlobalSettings | undefined
): Promise<void> {
  const isHooksEnabled = (): boolean => isAgentStatusHooksEnabledForAgent(getSettings(), 'codex')
  try {
    const status = await codexHookService.prepareRuntimeHomeForLaunch(
      home,
      undefined,
      isHooksEnabled,
      true
    )
    if (status.state === 'error') {
      console.warn('[codex-hook-service] hooks not installed in a pinned Codex home', status.detail)
    }
  } catch (error) {
    console.warn('[codex-hook-service] hooks not installed in a pinned Codex home', error)
  }
}
