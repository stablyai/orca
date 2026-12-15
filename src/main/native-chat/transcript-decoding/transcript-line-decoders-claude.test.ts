import { describe, expect, it } from 'vitest'
import { foldToolMessages } from '../../../shared/native-chat/tools/native-chat-tool-fold'
import {
  nativeChatTurnFold,
  nativeChatTurnFoldRow
} from '../../../shared/native-chat/transcript/folding/native-chat-turn-fold'
import { stripNoiseMessages } from '../../../shared/native-chat/transcript/messages/native-chat-noise'
import { isNativeChatProviderTurnStart } from '../../../shared/native-chat/transcript/turns/native-chat-provider-turn-start'
import { nativeChatQuietTurns } from '../../../shared/native-chat/transcript/turns/native-chat-quiet-turns'
import { nativeChatTranscriptSettledTurns } from '../../../shared/native-chat/transcript/turns/native-chat-terminal-turn'
import {
  nativeChatPositionalTurnKeys,
  nativeChatUserRowOpensTurn
} from '../../../shared/native-chat/transcript/turns/native-chat-turn-grouping'
import type { NativeChatMessage } from '../../../shared/native-chat/native-chat-types'
import {
  decodeClaudeChatTranscriptLine,
  decodeClaudeTranscriptLine
} from './transcript-line-decoders-claude'

const DELIVERY_CASES: readonly [string, Record<string, unknown>][] = [
  [
    'cross-session tag',
    {
      type: 'user',
      uuid: 'del-1',
      sessionId: 'session-1',
      timestamp: '2026-01-01T00:05:00.000Z',
      message: {
        role: 'user',
        content: '<cross-session-message from="worker">Checks passed</cross-session-message>'
      }
    }
  ],
  [
    'cross-session prose',
    {
      type: 'user',
      uuid: 'del-2',
      sessionId: 'session-1',
      timestamp: '2026-01-01T00:05:00.000Z',
      message: {
        role: 'user',
        content: [{ type: 'text', text: 'Another Claude session sent a message: Checks passed' }]
      }
    }
  ],
  [
    'teammate-message',
    {
      type: 'user',
      uuid: 'del-3',
      sessionId: 'session-1',
      timestamp: '2026-01-01T00:05:00.000Z',
      message: {
        role: 'user',
        content: '<teammate-message teammate_id="lead">Review done</teammate-message>'
      }
    }
  ],
  [
    'agent-message',
    {
      type: 'user',
      uuid: 'del-4',
      sessionId: 'session-1',
      timestamp: '2026-01-01T00:05:00.000Z',
      message: {
        role: 'user',
        content: '<agent-message from="bot">Wake up</agent-message>'
      }
    }
  ],
  [
    'arrived prose',
    {
      type: 'user',
      uuid: 'del-5',
      sessionId: 'session-1',
      timestamp: '2026-01-01T00:05:00.000Z',
      message: {
        role: 'user',
        content: 'A message arrived from helper: ready'
      }
    }
  ],
  [
    'channel envelope',
    {
      type: 'user',
      uuid: 'del-6',
      sessionId: 'session-1',
      timestamp: '2026-01-01T00:05:00.000Z',
      message: {
        role: 'user',
        content: '<channel source="discord">User replied</channel>'
      }
    }
  ],
  [
    'origin-less task-notification',
    {
      type: 'user',
      uuid: 'del-7',
      sessionId: 'session-1',
      timestamp: '2026-01-01T00:05:00.000Z',
      message: {
        role: 'user',
        content: '<task-notification><status>completed</status></task-notification>'
      }
    }
  ]
]

function decodeTerminalTranscript(
  records: readonly Record<string, unknown>[]
): NativeChatMessage[] {
  return records
    .map((record, index) => decodeClaudeChatTranscriptLine(JSON.stringify(record), `f-${index}`))
    .filter((row): row is NativeChatMessage => row !== null)
}

function projectTerminalFold(messages: readonly NativeChatMessage[]) {
  const cleaned = stripNoiseMessages(messages)
  const folded = foldToolMessages(cleaned)
  const turnKeys = nativeChatPositionalTurnKeys(folded, nativeChatUserRowOpensTurn)
  const settledKeys = new Set(turnKeys.filter((key): key is string => key !== undefined))
  const completedByTurn = Object.fromEntries(
    [...settledKeys].map((key) => [key, { startedAt: 0, workedSeconds: 4, thinking: false }])
  )
  const quiet = nativeChatQuietTurns(folded, turnKeys, completedByTurn, () => false)
  const foldRows = folded.map((message, index) =>
    nativeChatTurnFoldRow(message, turnKeys[index], undefined)
  )
  const fold = nativeChatTurnFold({
    rows: foldRows,
    settledTurnKeys: settledKeys,
    expandedTurnKeys: new Set()
  })
  const visibleTexts = folded
    .filter((_, index) => !quiet.rows.has(index) && !fold.foldedRows.has(index))
    .filter((message) => message.role === 'assistant')
    .map((message) =>
      message.blocks
        .filter((block) => block.type === 'text')
        .map((block) => block.text)
        .join('')
    )
  return { folded, turnKeys, quiet, fold, visibleTexts }
}

function compactBoundaryLine(isSidechain: boolean): string {
  return JSON.stringify({
    type: 'system',
    subtype: 'compact_boundary',
    uuid: 'b1',
    sessionId: 'session-1',
    timestamp: '2026-01-01T00:00:00.000Z',
    content: 'Conversation compacted',
    isSidechain,
    compactMetadata: { trigger: 'auto', preTokens: 120000 }
  })
}

describe.each([
  ['decodeClaudeTranscriptLine', decodeClaudeTranscriptLine],
  ['decodeClaudeChatTranscriptLine', decodeClaudeChatTranscriptLine]
])('%s compact boundaries', (_name, decode) => {
  it('decodes a main-chain boundary into one compaction status row', () => {
    const decoded = decode(compactBoundaryLine(false), 'fallback')
    expect(decoded).toMatchObject({ id: 'b1', role: 'system', source: 'transcript' })
    expect(decoded?.blocks).toEqual([
      {
        type: 'text',
        text: 'Context compacted',
        presentation: 'compaction',
        compaction: { tokensBefore: 120000 }
      }
    ])
  })

  it('drops a sidechain boundary', () => {
    expect(decode(compactBoundaryLine(true), 'fallback')).toBeNull()
  })
})

describe('decodeClaudeChatTranscriptLine hidden deliveries', () => {
  it.each(DELIVERY_CASES)(
    'opens a provider-turn-start for %s so the earlier settled answer stays visible and worker reads stay untouched',
    (_label, deliveryRecord) => {
      const line = JSON.stringify(deliveryRecord)
      const chatRow = decodeClaudeChatTranscriptLine(line, 'fallback')
      expect(chatRow).not.toBeNull()
      expect(isNativeChatProviderTurnStart(chatRow!)).toBe(true)

      // Worker transcript reads keep the original delivery text.
      const workerRow = decodeClaudeTranscriptLine(line, 'fallback')
      expect(workerRow?.role).toBe('user')
      expect(isNativeChatProviderTurnStart(workerRow!)).toBe(false)

      const transcript = decodeTerminalTranscript([
        {
          type: 'user',
          uuid: 'u1',
          sessionId: 'session-1',
          timestamp: '2026-01-01T00:00:00.000Z',
          message: { role: 'user', content: 'Audit the module' }
        },
        {
          type: 'assistant',
          uuid: 'a1-tool',
          sessionId: 'session-1',
          timestamp: '2026-01-01T00:00:03.000Z',
          message: {
            role: 'assistant',
            content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'a.ts' } }]
          }
        },
        {
          type: 'user',
          uuid: 'u1-res',
          sessionId: 'session-1',
          timestamp: '2026-01-01T00:00:04.000Z',
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }]
          }
        },
        {
          type: 'assistant',
          uuid: 'a1',
          sessionId: 'session-1',
          timestamp: '2026-01-01T00:00:06.000Z',
          message: { role: 'assistant', content: [{ type: 'text', text: 'First settled answer.' }] }
        },
        deliveryRecord,
        {
          type: 'assistant',
          uuid: 'a2-tool',
          sessionId: 'session-1',
          timestamp: '2026-01-01T00:05:02.000Z',
          message: {
            role: 'assistant',
            content: [{ type: 'tool_use', id: 't2', name: 'Read', input: { file_path: 'b.ts' } }]
          }
        },
        {
          type: 'user',
          uuid: 'u2-res',
          sessionId: 'session-1',
          timestamp: '2026-01-01T00:05:03.000Z',
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 't2', content: 'ok' }]
          }
        },
        {
          type: 'assistant',
          uuid: 'a2',
          sessionId: 'session-1',
          timestamp: '2026-01-01T00:05:05.000Z',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Wake reply answer.' }] }
        }
      ])

      const { visibleTexts } = projectTerminalFold(transcript)
      expect(visibleTexts).toEqual(['First settled answer.', 'Wake reply answer.'])

      // Turn 1's duration stops at A1 (6s), not across the 5-minute idle gap.
      const settled = nativeChatTranscriptSettledTurns(transcript)
      expect(settled.get('u1')?.workedSeconds).toBe(6)
    }
  )

  it('folds a NO_REPLY delivery turn whole while keeping the earlier settled answer visible', () => {
    const transcript = decodeTerminalTranscript([
      {
        type: 'user',
        uuid: 'u1',
        sessionId: 'session-1',
        timestamp: '2026-01-01T00:00:00.000Z',
        message: { role: 'user', content: 'Check status' }
      },
      {
        type: 'assistant',
        uuid: 'a1',
        sessionId: 'session-1',
        timestamp: '2026-01-01T00:00:04.000Z',
        message: { role: 'assistant', content: [{ type: 'text', text: 'All systems green.' }] }
      },
      {
        type: 'user',
        uuid: 'del-quiet',
        sessionId: 'session-1',
        timestamp: '2026-01-01T00:02:00.000Z',
        message: {
          role: 'user',
          content: '<cross-session-message from="monitor">Heartbeat</cross-session-message>'
        }
      },
      {
        type: 'assistant',
        uuid: 'a2-tool',
        sessionId: 'session-1',
        timestamp: '2026-01-01T00:02:02.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'tq', name: 'Read', input: { file_path: 's.txt' } }]
        }
      },
      {
        type: 'user',
        uuid: 'u2-res',
        sessionId: 'session-1',
        timestamp: '2026-01-01T00:02:03.000Z',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'tq', content: 'ok' }]
        }
      },
      {
        type: 'assistant',
        uuid: 'a2-quiet',
        sessionId: 'session-1',
        timestamp: '2026-01-01T00:02:04.000Z',
        message: { role: 'assistant', content: [{ type: 'text', text: 'NO_REPLY' }] }
      }
    ])

    const { visibleTexts, quiet } = projectTerminalFold(transcript)
    expect(visibleTexts).toEqual(['All systems green.'])
    expect(quiet.turns.has('del-quiet')).toBe(true)
    expect(quiet.turns.has('u1')).toBe(false)
  })

  it('keeps tool_result blocks on a sidecar delivery record and ignores harness machinery', () => {
    const withResult = decodeClaudeChatTranscriptLine(
      JSON.stringify({
        type: 'user',
        uuid: 'sidecar-1',
        sessionId: 'session-1',
        timestamp: '2026-01-01T00:01:00.000Z',
        message: {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 'toolu_1', content: 'done' },
            { type: 'text', text: '<cross-session-message>Ping</cross-session-message>' }
          ]
        }
      }),
      'fallback'
    )
    expect(withResult).not.toBeNull()
    expect(isNativeChatProviderTurnStart(withResult!)).toBe(false)
    expect(withResult?.blocks.some((block) => block.type === 'tool-result')).toBe(true)

    const machinery = decodeClaudeChatTranscriptLine(
      JSON.stringify({
        type: 'user',
        uuid: 'machinery-1',
        sessionId: 'session-1',
        timestamp: '2026-01-01T00:01:00.000Z',
        message: { role: 'user', content: '<system-reminder>Keep concise</system-reminder>' }
      }),
      'fallback'
    )
    expect(machinery ? isNativeChatProviderTurnStart(machinery) : false).toBe(false)

    const humanQuoted = decodeClaudeChatTranscriptLine(
      JSON.stringify({
        type: 'user',
        uuid: 'human-1',
        sessionId: 'session-1',
        origin: { kind: 'human' },
        timestamp: '2026-01-01T00:01:00.000Z',
        message: {
          role: 'user',
          content: 'Another Claude session sent a message: why did this fold?'
        }
      }),
      'fallback'
    )
    expect(humanQuoted?.role).toBe('user')
    expect(humanQuoted ? isNativeChatProviderTurnStart(humanQuoted) : true).toBe(false)
  })
})
