import { describe, expect, it } from 'vitest'
import { translate } from '../../../../i18n/mobile-i18n'
import { resolveMobileNativeChat } from '../../conversation/mobile-native-chat-eligibility'
import { mobileNativeChatEmptyState } from './mobile-native-chat-render-data'

describe('mobileNativeChatEmptyState', () => {
  it('greets a newly started Codex terminal chat before it reports a session id', () => {
    const resolved = resolveMobileNativeChat({ type: 'terminal', launchAgent: 'codex' })
    expect(resolved).toEqual({
      agent: 'codex',
      sessionId: null,
      transcriptPath: null,
      agentConfirmed: true,
      sessionLive: false
    })

    expect(
      mobileNativeChatEmptyState(
        'waiting-session',
        resolved?.agent,
        translate,
        undefined,
        resolved?.sessionLive
      )
    ).toEqual({
      title: 'Start a chat with Codex',
      subtitle: '',
      agent: 'codex'
    })
  })

  it('keeps not-found copy for a remembered session whose transcript is missing, while greeting live and ready empty chats', () => {
    expect(
      mobileNativeChatEmptyState('awaiting-transcript', 'claude', translate, undefined, true)
    ).toEqual({
      title: 'Start a chat with Claude',
      subtitle: '',
      agent: 'claude'
    })

    expect(
      mobileNativeChatEmptyState('awaiting-transcript', 'codex', translate, undefined, false)
    ).toEqual({
      title: "Can't find this conversation yet",
      subtitle: 'Send a message to start one.'
    })

    expect(
      mobileNativeChatEmptyState('ready', 'codex', translate, undefined, true, true)
    ).toBeNull()
  })
})
