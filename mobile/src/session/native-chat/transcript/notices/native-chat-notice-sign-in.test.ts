import { describe, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { translate as t } from '../../../../i18n/mobile-i18n'
import { nativeChatNoticeSignIn } from './native-chat-notice-sign-in'

describe('nativeChatNoticeSignIn', () => {
  it('does not offer a built-in terminal login for custom agents sharing a built-in name', () => {
    for (const agent of ['codex-acp', 'Codex']) {
      const result = nativeChatNoticeSignIn({
        failure: agentSessionFailureFact('notSignedIn'),
        rowId: 'row-1',
        names: {
          hostName: 'MacBook',
          agent,
          agentName: 'Codex',
          onRunInTerminal: vi.fn()
        },
        lineText: "Codex isn't signed in.",
        failureDetail: undefined,
        t
      })
      expect(result.signIn).toBeNull()
    }
  })

  it('does not offer managed account login for a custom agent named Claude', () => {
    const result = nativeChatNoticeSignIn({
      failure: agentSessionFailureFact('notSignedIn', { account: 'managed' }),
      rowId: 'row-1',
      names: {
        hostName: 'MacBook',
        agent: 'claude-acp',
        agentName: 'Claude',
        onRunInTerminal: vi.fn(),
        accountSignIn: { signIn: vi.fn(), signedInRow: null }
      },
      lineText: "Claude isn't signed in.",
      failureDetail: undefined,
      t
    })
    expect(result.signIn).toBeNull()
  })

  it('offers built-in terminal and managed sign-in by raw id while keeping agentName copy', () => {
    const onRunInTerminal = vi.fn()
    const codex = nativeChatNoticeSignIn({
      failure: agentSessionFailureFact('notSignedIn'),
      rowId: 'row-1',
      names: {
        hostName: 'MacBook',
        agent: 'codex',
        agentName: 'Codex',
        onRunInTerminal
      },
      lineText: "Codex isn't signed in.",
      failureDetail: undefined,
      t
    })
    codex.signIn?.onPress()
    expect(onRunInTerminal).toHaveBeenCalledWith('codex login --device-auth')

    const signInAccount = vi.fn()
    const claude = nativeChatNoticeSignIn({
      failure: agentSessionFailureFact('notSignedIn', { account: 'managed' }),
      rowId: 'row-2',
      names: {
        hostName: 'MacBook',
        agent: 'claude',
        agentName: 'Claude',
        accountSignIn: { signIn: signInAccount, signedInRow: null }
      },
      lineText: 'Raw host error',
      failureDetail: undefined,
      t
    })
    expect(claude.shownText).toBe("Claude isn't signed in.")
    claude.signIn?.onPress()
    expect(signInAccount).toHaveBeenCalledWith('claude', 'row-2')
  })
})
