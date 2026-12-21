import { describe, expect, it, vi } from 'vitest'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { copyClaudeConversation } from './claude-conversation-copy'

vi.mock('../structured/launch/claude-chat-account-pin', () => ({
  claudeChatAccountPin: () => ({ accountId: 'business' })
}))
vi.mock('../structured/launch/claude-launch-account', () => ({
  followsDesktopClaudeSelection: async () => false,
  claudeLaunchAccountHome: async (
    _router: unknown,
    _env: unknown,
    _recordHome: unknown,
    _follows: unknown,
    pin?: { accountId: string }
  ) => `/homes/${pin?.accountId ?? 'selected'}`
}))
vi.mock('../../native-chat/session-file-resolver', () => ({
  resolveSessionFilePath: async () => '/homes/business/projects/tree/source.jsonl'
}))
vi.mock('./claude-rewind-transcript', () => ({
  materializeClaudeConversationTranscript: async (input: { destinationDirectory: string }) => ({
    sessionId: 'copy',
    filePath: input.destinationDirectory
  })
}))

describe('copying a Claude conversation', () => {
  it("writes a fork's copy into the account home the fork launches under", async () => {
    const record = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: 'source' }))
    const input = {
      checkpoint: {
        selectedItemId: 'item',
        settled: true,
        throughMessage: { sessionId: 'source', uuid: 'message' }
      },
      identity: {
        sessionId: 'source',
        workspaceId: record.location.workspaceId,
        hostId: record.location.executionHostId,
        agent: 'claude' as const,
        providerHandle: null
      },
      providerSessionId: 'source',
      accountHome: record.accountHome
    }

    expect((await copyClaudeConversation({ ...input, record }, {})).filePath).toBe(
      '/homes/business/projects/tree'
    )
    // A copy for a new CLI has no chat record and goes where the selection launches.
    expect((await copyClaudeConversation(input, {})).filePath).toBe('/homes/selected/projects/tree')
  })
})
