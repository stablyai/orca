import { describe, expect, it } from 'vitest'
import type { AgentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import './bots-chats'
import { resolveChatAccountLabel } from './bots/chats/chat-runtime-fields'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test stub of the fields the label reads.
const asRecord = (stub: unknown) => stub as AgentSessionConversationView

describe('resolveChatAccountLabel', () => {
  it('labels a legacy WSL Claude chat through the account saved Linux auth path', () => {
    const record = asRecord({
      provider: 'claude',
      accountHome: { path: '/home/u/account' }
    })
    const label = resolveChatAccountLabel(record, {
      claudeManagedAccounts: [
        {
          id: 'acc-1',
          email: 'wsl@example.com',
          managedAuthPath: '//wsl.localhost/Ubuntu/home/u/account',
          wslLinuxAuthPath: '/home/u/account'
        }
      ] as never
    })
    expect(label).toBe('wsl@example.com')
  })
})
