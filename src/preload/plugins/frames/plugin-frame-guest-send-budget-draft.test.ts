import { describe, expect, it } from 'vitest'
import { createPluginFrameSendBudget } from './plugin-frame-guest-send-budget'

describe('chat.insertDraft preload send budget', () => {
  it('admits multi-megabyte chat.insertDraft payloads in isolated guests', () => {
    const budget = createPluginFrameSendBudget()
    const bytes = new Uint8Array(1024 * 1024)
    expect(
      budget({
        kind: 'req',
        id: 1,
        method: 'chat.insertDraft',
        params: { attachments: [{ name: 'shot.png', mimeType: 'image/png', bytes }] }
      })
    ).toBeNull()
  })
})
