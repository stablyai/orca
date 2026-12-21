import { describe, expect, it, vi } from 'vitest'
import { agentSessionRefusalError } from '../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { reportCliChatResumeFailureInChat } from './cli-chat-resume-feedback'

const activate = vi.hoisted(() => vi.fn<() => Promise<boolean>>())

vi.mock('@/lib/agent-session/open/activate-ai-vault-structured-session', () => ({
  activateAiVaultStructuredSession: activate
}))

const holder = { sessionId: 'closed-chat', workspaceId: 'folder:project' }
const heldElsewhere = agentSessionRefusalError('agent_session_conflict', {
  reason: 'conversationHeldElsewhere',
  owner: holder
})

describe('Continue in chat refused because another chat holds the conversation', () => {
  it('keeps the failed chat when the holding chat does not open', async () => {
    activate.mockResolvedValueOnce(false)
    const dropChat = vi.fn()

    await reportCliChatResumeFailureInChat(heldElsewhere, { kind: 'local' }, dropChat)

    expect(activate).toHaveBeenCalledWith({ structuredSession: holder }, undefined, {
      kind: 'local'
    })
    expect(dropChat).not.toHaveBeenCalled()
  })

  it('closes the failed chat only once the holding chat opened', async () => {
    const dropChat = vi.fn()
    let droppedBeforeOpen = false
    activate.mockImplementationOnce(async () => {
      droppedBeforeOpen = dropChat.mock.calls.length > 0
      return true
    })

    await reportCliChatResumeFailureInChat(heldElsewhere, { kind: 'local' }, dropChat)

    expect(droppedBeforeOpen).toBe(false)
    expect(dropChat).toHaveBeenCalledOnce()
  })
})
