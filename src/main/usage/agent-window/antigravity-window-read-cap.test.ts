import { afterEach, expect, it, vi } from 'vitest'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { collectAgentWindowUsage } from './agent-window-usage'
import { readAntigravityWindowUsage } from './antigravity-transcript-usage'

vi.mock(
  '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage',
  () => ({ readAgentSessionRecordStore: vi.fn() })
)
vi.mock('./antigravity-transcript-usage', () => ({ readAntigravityWindowUsage: vi.fn() }))

afterEach(() => vi.useRealTimers())

it('ends before the second the transcript read starts in, despite the tail', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the collector reads only the record's chain.
  vi.mocked(readAgentSessionRecordStore).mockReturnValue({
    getRecord: () => ({
      sessionId: 'chat-1',
      provider: 'antigravity',
      providerHandleChain: [{ handle: { nativeId: 'conversation-1' } }]
    })
  } as unknown as ReturnType<typeof readAgentSessionRecordStore>)
  vi.mocked(readAntigravityWindowUsage).mockResolvedValue(null)
  const before = Date.UTC(2026, 0, 1, 0, 0, 10, 600)
  vi.useFakeTimers({ now: before })
  await collectAgentWindowUsage(
    'antigravity',
    {
      worktreeId: null,
      terminalSessionId: null,
      startedAt: before - 60_000,
      completedAt: before + 20_000,
      chatSessionId: 'chat-1'
    },
    { claudeUsage: null, codexUsage: null }
  )
  const to = vi.mocked(readAntigravityWindowUsage).mock.calls[0]?.[3] ?? Infinity
  expect(to).toBe(Date.UTC(2026, 0, 1, 0, 0, 10, 0) - 1)
})
