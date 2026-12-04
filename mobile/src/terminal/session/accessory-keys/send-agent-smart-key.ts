import {
  AGENT_SMART_KEY_STEP_MS,
  type AgentSmartKey
} from '../../../../../src/shared/terminal/input/agent-smart-keys'
import type { MobileSessionController } from '../../../session/use-mobile-session-controller'

/**
 * Sends an agent key's writes, paced. Later writes belong to the same press, so a scroll after
 * release mustn't drop them; a tab switch does.
 */
export function sendAgentSmartKey(
  controller: Pick<MobileSessionController, 'activeHandleRef' | 'prepareAccessoryPress'>,
  key: AgentSmartKey
): void {
  const handle = controller.activeHandleRef.current
  void (async () => {
    for (const [index, bytes] of key.writes.entries()) {
      if (index > 0) {
        await new Promise((resolve) => setTimeout(resolve, AGENT_SMART_KEY_STEP_MS))
      }
      if (controller.activeHandleRef.current !== handle) {
        return
      }
      if (!(await controller.prepareAccessoryPress({ bytes }).tap())) {
        return
      }
    }
  })()
}
