import { expect, it, vi } from 'vitest'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { findAntigravityTranscriptSource } from '../../antigravity/transcripts/antigravity-transcript-source-discovery'
import { collectAgentWindowUsage } from './agent-window-usage'

vi.mock(
  '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage',
  () => ({ readAgentSessionRecordStore: vi.fn() })
)
vi.mock('../../antigravity/transcripts/antigravity-transcript-source-discovery', () => ({
  findAntigravityTranscriptSource: vi.fn()
}))

const input = {
  worktreeId: null,
  terminalSessionId: null,
  startedAt: Date.parse('2026-06-01T10:00:00Z'),
  completedAt: Date.parse('2026-06-01T10:02:00Z'),
  chatSessionId: 'chat-1'
}
const clients = { claudeUsage: null, codexUsage: null }

function chatWithConversations(...ids: string[]): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the collector reads only the record's chain.
  vi.mocked(readAgentSessionRecordStore).mockReturnValue({
    getRecord: () => ({
      sessionId: 'chat-1',
      provider: 'antigravity',
      providerHandleChain: ids.map((nativeId) => ({ handle: { nativeId } }))
    })
  } as unknown as ReturnType<typeof readAgentSessionRecordStore>)
}

it('asks to retry when a transcript could not be read, but not when it does not exist', async () => {
  chatWithConversations('conversation-1')
  vi.mocked(findAntigravityTranscriptSource).mockRejectedValue(new Error('timed out'))
  await expect(collectAgentWindowUsage('antigravity', input, clients)).resolves.toMatchObject({
    status: 'unavailable',
    unavailableReason: 'scan_failed'
  })

  vi.mocked(findAntigravityTranscriptSource).mockResolvedValue({ kind: 'missing' })
  await expect(collectAgentWindowUsage('antigravity', input, clients)).resolves.toMatchObject({
    status: 'unavailable',
    unavailableReason: 'no_matching_session'
  })
})
