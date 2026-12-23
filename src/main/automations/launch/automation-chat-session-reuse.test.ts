import { describe, expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { AutomationChatLaunchRequest } from './automation-chat-agent-launch'
import { reuseAutomationChat } from './automation-chat-session-reuse'

const send = vi.hoisted(() => vi.fn(async () => ({ ok: true as const })))
vi.mock('../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => ({ send })
}))
vi.mock('../../runtime/session-tabs/chat/background-chat-tab-publication', () => ({
  publishChatTabInBackground: async () => undefined
}))

function reuse(savedWorkspaceId: string, automationWorkspaceId: string) {
  const store = {
    readOnly: false,
    selectWritableRecord: () => ({ kind: 'writable' }),
    isSessionUnreadable: () => false,
    getConversation: () => ({
      provider: 'claude',
      location: { workspaceId: savedWorkspaceId },
      currentFence: 'fence'
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reuse calls only these two.
  const runtime = {
    openAgentSessionRecordStore: async () => store,
    ensureStructuredAgentSessionHost: async () => undefined
  } as unknown as OrcaRuntimeService
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reuse reads only these fields.
  const request = {
    automation: {
      id: 'automation',
      agentId: 'claude',
      workspaceId: automationWorkspaceId,
      prompt: 'go'
    },
    run: { id: 'current', title: 't', scheduledFor: 1, createdAt: 2 },
    runs: [
      {
        id: 'previous',
        automationId: 'automation',
        sessionKind: 'chat',
        chatSessionId: 's1',
        createdAt: 1
      }
    ],
    gate: { check: () => {}, accept: () => {}, open: () => true }
  } as unknown as AutomationChatLaunchRequest
  return reuseAutomationChat(runtime, request)
}

describe('automation chat reuse across drive-separator spellings', () => {
  it('reuses a chat saved under the other spelling of the same worktree', async () => {
    const reused = await reuse('repo::C:\\app', 'repo::C:/app')
    expect(reused?.chatSessionId).toBe('s1')
    // The automation's own spelling, as a fresh launch reports, not the record's stored one.
    expect(reused?.workspaceId).toBe('repo::C:/app')
  })

  it('still never reuses a chat in another worktree', async () => {
    expect(await reuse('repo::C:\\other', 'repo::C:/app')).toBeNull()
  })
})
