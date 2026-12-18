import { expect, it, vi } from 'vitest'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { collectAgentWindowUsage } from './agent-window-usage'
import { readAntigravityWindowUsage } from './antigravity-transcript-usage'

vi.mock(
  '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage',
  () => ({ readAgentSessionRecordStore: vi.fn() })
)
vi.mock('./antigravity-transcript-usage', () => ({ readAntigravityWindowUsage: vi.fn() }))

it('does not read past the moment the transcript read starts, despite the tail', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the collector reads only the record's chain.
  vi.mocked(readAgentSessionRecordStore).mockReturnValue({
    getRecord: () => ({
      sessionId: 'chat-1',
      provider: 'antigravity',
      providerHandleChain: [{ handle: { nativeId: 'conversation-1' } }]
    })
  } as unknown as ReturnType<typeof readAgentSessionRecordStore>)
  vi.mocked(readAntigravityWindowUsage).mockResolvedValue(null)
  const before = Date.now()
  await collectAgentWindowUsage(
    'antigravity',
    {
      worktreeId: null,
      terminalSessionId: null,
      startedAt: before - 60_000,
      completedAt: before,
      chatSessionId: 'chat-1'
    },
    { claudeUsage: null, codexUsage: null }
  )
  const to = vi.mocked(readAntigravityWindowUsage).mock.calls[0]?.[3] ?? Infinity
  expect(to).toBeLessThan(before + 30_000)
})
