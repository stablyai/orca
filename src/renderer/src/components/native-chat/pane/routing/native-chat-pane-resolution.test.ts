import { describe, expect, it } from 'vitest'
import { resolveNativeChatSession } from './native-chat-pane-resolution'

describe('resolveNativeChatSession', () => {
  it('resolves a live Copilot terminal session for the chat view', () => {
    expect(
      resolveNativeChatSession({
        paneKey: 'tab-1:leaf-1',
        launchAgent: 'copilot',
        ptyId: 'pty-1'
      })
    ).toEqual({
      agent: 'copilot',
      sessionId: null,
      transcriptPath: null,
      ptyId: 'pty-1',
      paneKey: 'tab-1:leaf-1'
    })
  })

  it('returns null without supported agent evidence', () => {
    expect(resolveNativeChatSession({ paneKey: 'tab-1:leaf-1', ptyId: 'pty-1' })).toBeNull()
    expect(
      resolveNativeChatSession({
        paneKey: 'tab-1:leaf-1',
        launchAgent: 'gemini',
        ptyId: 'pty-1'
      })
    ).toBeNull()
  })
})
