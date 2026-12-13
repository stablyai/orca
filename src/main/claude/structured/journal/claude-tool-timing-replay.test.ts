import { afterEach, expect, it } from 'vitest'
import { openStopJournal } from '../../../native-chat/agent-session-journal/journal-stop-writer.test-fixture'
import { keptClaudeToolCalls } from '../../relay/claude-kept-turn'
import { createClaudeJournalTranslator } from './claude-structured-journal-translation'

let journal: ReturnType<typeof openStopJournal> | undefined
const translators: ReturnType<typeof createClaudeJournalTranslator>[] = []
afterEach(() => {
  for (const translator of translators.splice(0)) {
    translator.dispose()
  }
  journal?.close()
  journal = undefined
})

it('keeps a saved start across reattach without timing the replay as a live result', () => {
  const saved = openStopJournal()
  journal = saved
  const before = createClaudeJournalTranslator({ sink: saved.sink, observeToolTimings: true })
  const after = createClaudeJournalTranslator({ sink: saved.sink, observeToolTimings: true })
  translators.push(before, after)
  const send = (translator: typeof before, id: string, at: number, end = false, newSend = false) =>
    translator.handle({
      type: 'message',
      sessionId: 'chat-1',
      observedAt: at,
      ...(newSend ? { startedSend: { clientMessageId: 'new-send', requestedAt: at } } : {}),
      message: {
        type: end ? 'user' : 'assistant',
        session_id: 'provider-1',
        parent_tool_use_id: null,
        uuid: `${id}-${end ? 'end' : 'start'}`,
        message: {
          role: end ? 'user' : 'assistant',
          content: [
            end
              ? { type: 'tool_result', tool_use_id: id, content: 'done' }
              : { type: 'tool_use', id, name: 'check', input: {} }
          ]
        }
      }
    })
  const timing = (id: string) =>
    saved
      .items()
      .flatMap(({ body }) =>
        body.kind === 'tool-call' && body.callId === id ? [body.observedTiming ?? null] : []
      )
  send(before, 'startup-replay', 800)
  send(before, 'startup-replay', 900, true)
  expect(timing('startup-replay')).toEqual([null])
  send(before, 'kept-call', 1_000, false, true)
  expect(timing('kept-call')).toEqual([{ startedAt: 1_000 }])
  after.adoptKept({
    turn: null,
    tools: keptClaudeToolCalls(saved.items()),
    backgroundTasks: [],
    subagentLaunches: new Map()
  })
  // The replay now arrives minutes later. Its fresh receipt time is not the original result's.
  send(after, 'kept-call', 100_000)
  send(after, 'kept-call', 100_001, true)
  expect(timing('kept-call')).toEqual([{ startedAt: 1_000 }])
  send(after, 'replayed-call', 100_002)
  send(after, 'replayed-call', 100_003, true)
  expect(timing('replayed-call')).toEqual([null])
  send(after, 'new-call', 200_000, false, true)
  send(after, 'new-call', 200_250, true)
  expect(timing('new-call')).toEqual([{ startedAt: 200_000, completedAt: 200_250 }])
})
