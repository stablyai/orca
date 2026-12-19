import { afterEach, expect, it, vi } from 'vitest'
import { readAgentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { createClaudeTranscriptImportPlan } from './claude-transcript-import-plan'
import { createClaudeTranscriptItemReader } from './claude-transcript-item-reader'
import { parseJournalHistoryMutations } from '../../native-chat/agent-session-journal/writing/journal-writer-step'

const SESSION = 'orca-chat'
const PROVIDER = '5b0c3a52-8f43-4d0e-9f7e-2f0a3c1d6e41'

// The CLI's own limit row as its transcript keeps it: typed fields are camelCase, so only the line
// says when the limit resets.
const rows = [
  {
    type: 'user',
    uuid: 'u1',
    parentUuid: null,
    sessionId: PROVIDER,
    timestamp: '2026-11-25T07:29:00.000Z',
    message: { role: 'user', content: 'Synthetic turn u1' }
  },
  {
    type: 'assistant',
    uuid: 'a1',
    parentUuid: 'u1',
    sessionId: PROVIDER,
    // 2:30am in New York, half an hour before the reset the line names.
    timestamp: '2026-11-25T07:30:00.000Z',
    error: 'rate_limit',
    isApiErrorMessage: true,
    apiError: 'usage_limit_reached',
    apiErrorStatus: 429,
    message: {
      id: 'msg-a1',
      type: 'message',
      role: 'assistant',
      model: '<synthetic>',
      content: [
        { type: 'text', text: "You've hit your session limit · resets 3am (America/New_York)" }
      ]
    }
  }
]

afterEach(() => {
  vi.useRealTimers()
})

it('reads a limit row caught up after its reset against when it was written', async () => {
  // Read back at 10am, after the 3am reset: "3am" is that morning's, not the next one.
  vi.useFakeTimers({ now: Date.parse('2026-11-25T15:00:00.000Z'), toFake: ['Date'] })
  const items = await createClaudeTranscriptItemReader(
    { historyItems: async () => [], claudeHistoryPrompts: async () => [] },
    SESSION,
    [],
    []
  )
  const plan = createClaudeTranscriptImportPlan({
    sessionId: SESSION,
    providerSessionId: PROVIDER,
    epoch: 'epoch',
    items,
    rewound: false,
    check: () => {}
  })
  for (const row of rows) {
    await items.loadRow(row, PROVIDER)
    await plan.restore(row)
  }
  const mutations =
    (await plan.finish())?.flatMap((entry) =>
      parseJournalHistoryMutations(entry.serializedMutations)
    ) ?? []
  plan.dispose()
  const limits = mutations.flatMap((row) => {
    const fact =
      row.kind === 'item' && row.body.kind === 'status'
        ? readAgentSessionFailureFact(row.body.failure)
        : undefined
    return fact?.kind === 'usageLimitReached' ? [fact.usageLimit] : []
  })
  const resetsAt = Date.parse('2026-11-25T08:00:00.000Z')
  expect(limits).toEqual([
    { window: 'session', resetsAt, blockers: [{ provider: 'claude', scope: '5h', resetsAt }] }
  ])
})
