import { useAppStore } from '@/store/index'
import { isAgentCliUpdateAgent } from '../../../../../shared/agent-launch/installation/agent-cli-update'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

/** A launch is when the host's own CLI matters; the deferred, rate-limited check never holds it up. */
export function checkAgentCliUpdatesOnLaunch(agent: string, target: RuntimeClientTarget): void {
  if (!isAgentCliUpdateAgent(agent)) {
    return
  }
  void Promise.resolve()
    .then(() => useAppStore.getState().checkAgentCliUpdates(target))
    .catch(() => {})
}
