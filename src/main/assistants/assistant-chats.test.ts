import { afterEach, describe, expect, it, vi } from 'vitest'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { openAssistantChat, type AssistantChatsRuntime } from './assistant-chats'

const assistant = { id: 'a-1', agent: 'claude' as const, folderWorkspaceId: 'fw-1' }
const location = { workspaceId: folderWorkspaceKey('fw-1') }

function setUp(onReveal: () => void) {
  const host = {
    deps: { store: { getConversation: () => ({ location, provider: 'claude' }) } },
    revealSession: async () => {
      onReveal()
      return { sessionId: 's-1', workspaceId: location.workspaceId, agent: 'claude' }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the members above are read.
  const fakeHost = host as unknown as Parameters<typeof setStructuredAgentSessionHost>[0]
  setStructuredAgentSessionHost(fakeHost)
  const publish = vi.fn(async (input: { workspaceAuthority?: { check(): void } }) => {
    input.workspaceAuthority?.check()
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these runtime members are called.
  const runtime = {
    ensureStructuredAgentSessionHost: async () => {},
    chatTabPersonOf: () => 'host',
    publishStructuredAgentSessionTab: publish,
    prepareStructuredAgentSessionRevealWorkspace: async () => ({
      current: () => true,
      check: () => {},
      release: () => {}
    })
  } as unknown as AssistantChatsRuntime
  return { runtime, publish }
}

afterEach(() => setStructuredAgentSessionHost(null))

describe('reopening an assistant chat', () => {
  it('publishes the tab while the assistant is pinned', async () => {
    const { runtime, publish } = setUp(() => {})
    await openAssistantChat(runtime, assistant, 's-1', () => true)
    expect(publish).toHaveBeenCalledTimes(1)
  })

  it('gives no tab to a chat whose assistant was unpinned while it reopened', async () => {
    let pinned = true
    const { runtime, publish } = setUp(() => {
      pinned = false
    })
    await expect(openAssistantChat(runtime, assistant, 's-1', () => pinned)).rejects.toThrow(
      'assistant_chat_not_found'
    )
    expect(publish).not.toHaveBeenCalled()
  })
})
