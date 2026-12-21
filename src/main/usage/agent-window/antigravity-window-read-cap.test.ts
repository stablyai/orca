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

it('waits out the open second so its steps count, then ends before the next one', async () => {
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
  const collected = collectAgentWindowUsage(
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
  await vi.advanceTimersByTimeAsync(400)
  await collected
  const to = vi.mocked(readAntigravityWindowUsage).mock.calls[0]?.[3] ?? Infinity
  expect(to).toBe(Date.UTC(2026, 0, 1, 0, 0, 11, 0) - 1)
})
