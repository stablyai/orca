import { describe, expect, it } from 'vitest'
import type { AgentSessionTurnActivity } from '../../../../shared/agent-session/agent-session-wire'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { selectStructuredAgentTurnActivity } from '../../../../shared/native-chat/transcript/turns/native-chat-turn-activity'
import {
  createCodexHistoryTranslator,
  createCodexJournalTranslator
} from '../../../codex/structured/journal/codex-structured-journal-translation'
import type { StructuredAgentSessionEventSink } from '../journal-ingress/structured-agent-session-event-sink'
import { createCodexProviderActivityReader } from './provider-frame-activity'

describe('Codex live activity ownership', () => {
  function session() {
    const activities: (AgentSessionTurnActivity | null)[] = []
    const written: AgentJournalItemBody[] = []
    const sink: StructuredAgentSessionEventSink = {
      appendItem: (_id, body) => {
        written.push(body)
      },
      appendTombstone: () => {},
      publish: () => {},
      setActivity: (activity) => {
        activities.push(activity)
      }
    }
    const deps = { sink, sessionId: 's', primaryThreadId: () => 'root' }
    const translator = createCodexJournalTranslator(deps)
    function send(method: string, params: Record<string, unknown>, turnId = 'live') {
      expect(
        translator.handle({
          type: 'notification',
          sessionId: 's',
          threadId: 'root',
          method,
          params: { turnId, ...params }
        }).accepted
      ).toBe(true)
    }
    return { activities, written, translator, send, deps }
  }

  const retry = { willRetry: true, error: { message: 'Reconnecting... 1/3' } }
  const sleep = { item: { id: 'a', type: 'sleep', durationMs: 5000 } }
  const progress = 'item/mcpToolCall/progress'
  const delta = 'item/reasoning/summaryTextDelta'

  it('leaves transcript work to its rows', () => {
    const { send, activities } = session()
    send('turn/started', {})
    for (const type of [
      'agentMessage',
      'plan',
      'reasoning',
      'commandExecution',
      'fileChange',
      'mcpToolCall',
      'dynamicToolCall',
      'collabAgentToolCall',
      'subAgentActivity',
      'webSearch',
      'imageView',
      'imageGeneration'
    ]) {
      send('item/started', { item: { type, id: type, phase: 'commentary' } })
    }
    expect(activities.filter(Boolean)).toEqual([])
  })

  it.each(['a', 'b'])('settles only %s first and ignores duplicate or late progress', (first) => {
    const { send, activities } = session()
    send('turn/started', {})
    const start = activities.length
    send('item/started', sleep)
    send(progress, { itemId: 'b', message: '**Indexing files**' })
    send('item/started', sleep)
    const tool = { item: { id: 'b', type: 'mcpToolCall', status: 'failed' } }
    send('item/completed', first === 'a' ? sleep : tool)
    send('item/completed', first === 'a' ? tool : sleep)
    send(progress, { itemId: 'b', message: 'Late progress' })
    send('item/started', sleep)
    expect(activities.slice(start).map((a) => a?.text ?? null)).toEqual([
      'Waiting for 5s',
      'Indexing files',
      ...(first === 'b' ? ['Waiting for 5s'] : []),
      null
    ])
  })

  it('keeps identical progress in place and drops only the invalidated message', () => {
    const read = createCodexProviderActivityReader()
    const report = (itemId: string, message: string) => read(progress, { itemId, message })
    expect(report('a', '**Reading files**')).toEqual({ text: 'Reading files' })
    expect(report('b', 'Running checks')).toEqual({ text: 'Running checks' })
    expect(report('a', 'Reading files')).toBeUndefined()
    expect(report('b', '{"value":1}')).toEqual({ text: 'Reading files' })
    expect(report(' ', 'Invalid item')).toBeUndefined()
  })

  it('keeps reasoning fragments and summary indices local to an open item', () => {
    const read = createCodexProviderActivityReader()
    const part = (itemId: string, summaryIndex: number, text: string) =>
      read(delta, { itemId, summaryIndex, delta: text })
    expect(part('a', 0, '**Checking')).toBeUndefined()
    expect(part('b', 0, '**Reading logs**')).toEqual({ text: 'Reading logs' })
    expect(part('a', 0, ' files**')).toEqual({ text: 'Checking files' })
    expect(read('item/reasoning/summaryPartAdded', { itemId: 'a', summaryIndex: 1 })).toEqual({
      text: 'Reading logs'
    })
    expect(part('a', 0, 'Old')).toBeUndefined()
    expect(read('item/completed', { item: { id: 'b', type: 'reasoning' } })).toBeNull()
    expect(part('b', 1, 'Late')).toBeUndefined()
  })

  it('keeps retry above ongoing work until fresh model output and drops all candidates on failure', () => {
    const { send, activities } = session()
    send('turn/started', {})
    send('item/started', sleep)
    send('error', retry)
    const count = activities.length
    send(progress, { itemId: 'b', message: 'Scanning project' })
    send('item/completed', sleep)
    expect(activities).toHaveLength(count)
    send('item/started', { item: { id: 'c', type: 'agentMessage' } })
    expect(activities.at(-1)?.text).toBe('Scanning project')
    send('error', retry)
    send('item/started', { item: { id: 'c', type: 'agentMessage' } })
    expect(activities.at(-1)?.retry).toBeDefined()
    send('item/agentMessage/delta', { itemId: 'c', delta: 'Hello' })
    expect(activities.at(-1)?.text).toBe('Scanning project')
    send('error', { willRetry: false, error: { message: 'Failed' } })
    expect(activities.at(-1)).toBeNull()
    send(progress, { itemId: 'b', message: 'Late' })
    expect(activities.at(-1)).toBeNull()
    send('item/started', { item: { id: 'd', type: 'contextCompaction' } })
    send('thread/compacted', {})
    expect(activities.at(-1)).toBeNull()
  })

  it('retires only compaction on the legacy notification', () => {
    const read = createCodexProviderActivityReader()
    read('item/started', sleep)
    read('item/started', { item: { id: 'c', type: 'contextCompaction' } })
    expect(read('thread/compacted', {})).toEqual({ text: 'Waiting for 5s' })
  })

  it('limits publication and retry row suppression to the foreground across kept replay', () => {
    const { send, activities, translator, written } = session()
    send(progress, { itemId: 'before', message: 'No turn' })
    expect(activities).toEqual([])
    translator.seedKeptTurns('root', [
      { id: 'old', running: false },
      { id: 'live', running: true }
    ])
    send('item/started', sleep)
    expect(activities.at(-1)?.text).toBe('Waiting for 5s')
    const count = activities.length
    send('turn/started', {}, 'old')
    send(progress, { itemId: 'b', message: 'Old progress' }, 'old')
    send('error', retry, 'old')
    expect(written.at(-1)).not.toHaveProperty('liveRetryShown')
    send('turn/completed', {}, 'old')
    expect(activities).toHaveLength(count)
  })

  it('keeps a replacement turn visible through old settlement and clears it on primary restore', () => {
    const { send, activities, deps } = session()
    send('turn/started', {}, 'old')
    send('turn/started', {})
    send('item/started', sleep)
    send('turn/completed', {}, 'old')
    expect(activities.at(-1)?.text).toBe('Waiting for 5s')
    createCodexHistoryTranslator(deps).restoreThread('root', { turns: [] })
    expect(activities.at(-1)).toBeNull()
  })

  it('keeps a pre-start retry through the turn start and rejects it after settlement', () => {
    const { send, activities, written } = session()
    send('error', retry)
    send('turn/started', {})
    expect(activities.at(-1)?.retry).toBeDefined()
    send('turn/completed', { turn: { id: 'live', status: 'interrupted' } })
    send('error', retry)
    expect(activities.at(-1)).toBeNull()
    expect(written.at(-1)).not.toHaveProperty('liveRetryShown')
  })

  it('normalizes live progress even when it contains a tool preview and scopes it to its turn', () => {
    const activity = { turnId: 'live', text: 'Earlier\n  Checking pnpm test results  ' }
    expect(selectStructuredAgentTurnActivity('live', activity)?.text).toBe(
      'Checking pnpm test results'
    )
    expect(selectStructuredAgentTurnActivity('old', activity)).toBeNull()
  })
})
