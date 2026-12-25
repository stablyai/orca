import type { MobileSessionGroups } from '../../../session/mobile-session-groups'
import {
  AGENT_SMART_KEY_STEP_MS,
  type AgentSmartKey
} from '../../../../../src/shared/terminal/input/agent-smart-keys'

/**
 * Sends an agent key's writes, paced. Later writes belong to the same press, so a scroll after
 * release mustn't drop them; a tab switch does.
 */
export function sendAgentSmartKey(
  controller: Pick<MobileSessionGroups, 'selection' | 'accessorySelection'>,
  key: AgentSmartKey
): void {
  const handle = controller.selection.activeHandleRef.current
  void (async () => {
    for (const [index, bytes] of key.writes.entries()) {
      if (index > 0) {
        await new Promise((resolve) => setTimeout(resolve, AGENT_SMART_KEY_STEP_MS))
      }
      if (controller.selection.activeHandleRef.current !== handle) {
        return
      }
      if (!(await controller.accessorySelection.prepareAccessoryPress({ bytes }).tap())) {
        return
      }
    }
  })()
}
