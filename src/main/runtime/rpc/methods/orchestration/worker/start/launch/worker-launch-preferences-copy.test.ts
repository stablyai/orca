import { describe, expect, it } from 'vitest'
import { isStructuredOnlyWorkerLaunchPreferences } from '../../../../../../../../shared/agent-launch/choices/agent-launch-model-preferences'
import { TUI_AGENT_AUTO_PICK_ORDER } from '../../../../../../../../shared/agent-launch/catalog/tui-agent-selection'
import {
  createWorkerLaunchReceipt,
  settleWorkerLaunchPreferencesForMode
} from './worker-launch-preferences'

describe('settleWorkerLaunchPreferencesForMode', () => {
  it("drops an inherited model a terminal can't apply but keeps the agent copy", () => {
    const agent = TUI_AGENT_AUTO_PICK_ORDER.find(isStructuredOnlyWorkerLaunchPreferences)!
    const copy = `${agent}.quick`
    const settled = settleWorkerLaunchPreferencesForMode(
      agent,
      'terminal',
      true,
      {
        preferences: { model: 'some-model', agentCopy: copy },
        receipt: createWorkerLaunchReceipt({ agent })
      },
      undefined
    )
    expect(settled.launch.preferences).toEqual({ agentCopy: copy })
    expect(settled.warning).toBeTruthy()
  })
})
