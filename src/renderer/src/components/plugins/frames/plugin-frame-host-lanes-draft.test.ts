import { describe, expect, it } from 'vitest'
import { createPanelMessageBudget } from '../../../../../shared/plugins/frames/plugin-panel-message-budget'
import { createPluginFrameLanes, pluginFrameLaneFor } from './plugin-frame-host-lanes'

describe('chat.insertDraft frame lane', () => {
  it('routes chat.insertDraft through its dedicated attachment lane', () => {
    const lanes = createPluginFrameLanes()
    const shared = createPanelMessageBudget()
    expect(
      pluginFrameLaneFor({ kind: 'req', id: 1, method: 'chat.insertDraft' }, lanes, shared)
    ).toBe(lanes.draft)
  })
})
