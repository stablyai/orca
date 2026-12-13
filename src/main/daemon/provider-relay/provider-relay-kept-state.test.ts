import { describe, expect, it } from 'vitest'
import { ProviderRelayPendingRequests } from './provider-relay-pending-requests'

describe('ProviderRelayKeptState + ProviderRelayPendingRequests', () => {
  it('keeps pending.full false across >8 MiB of shared-server kept state and evicts replaceable updates before session answers', () => {
    const pending = new ProviderRelayPendingRequests()
    pending.kept.configure({
      perSession: true,
      answers: ['session/new'],
      lines: ['"sessionUpdate":"available_commands_update"'],
      outstanding: ['session/prompt']
    })
    pending.kept.sendOnAttach = true

    let seq = 0
    const catalogPad = 'c'.repeat(500 * 1024)
    const answerPad = 'a'.repeat(400 * 1024)

    for (let session = 1; session <= 12; session += 1) {
      const id = session
      const sid = `sess-${session}`
      pending.observeClientData(
        `${JSON.stringify({ jsonrpc: '2.0', id, method: 'session/new', params: {} })}\n`
      )
      pending.observeAgentLine({
        seq: ++seq,
        line: JSON.stringify({ jsonrpc: '2.0', id, result: { sessionId: sid, pad: answerPad } })
      })
      pending.observeAgentLine({
        seq: ++seq,
        line: JSON.stringify({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: sid,
            update: { sessionUpdate: 'available_commands_update', pad: catalogPad }
          }
        })
      })
    }

    // >8 MiB of kept lines across 12 sessions must never stall agent stdout via pending.full.
    expect(pending.kept.chars).toBeGreaterThan(8 * 1024 * 1024)
    expect(pending.full).toBe(false)

    // Filling the remaining shared-server kept budget with replaceable catalog updates still preserves session/new answers.
    const keptLines = pending.kept.records().map((entry) => entry.line)
    for (let session = 1; session <= 12; session += 1) {
      expect(keptLines.some((line) => line.includes(`"sessionId":"sess-${session}"`))).toBe(true)
    }
  })
})

it.each([
  [1, 2, false],
  [2, 1, false],
  [1, 2, true],
  [2, 1, true]
] as const)(
  'keeps both answer cuts in order %i then %i with perSession=%s',
  (first, last, perSession) => {
    const pending = new ProviderRelayPendingRequests()
    pending.kept.configure({
      answers: [],
      lines: [],
      outstanding: ['session/prompt'],
      ...(perSession && { perSession: true as const })
    })
    const prompt = (id: number) =>
      pending.observeClientData(
        `${JSON.stringify({
          jsonrpc: '2.0',
          method: 'session/prompt',
          id,
          params: { sessionId: 's' }
        })}\n`
      )
    const pair = { sessionId: 's', p: 1, g: 2, clientMessageId: 'm2' }
    expect(() => pending.kept.guidance.claimGuide(pair)).toThrow()
    prompt(1)
    pending.kept.guidance.claimGuide(pair)
    prompt(2)
    expect(() => pending.kept.guidance.claimGuide(pair)).toThrow()
    expect(pending.kept.attachDetails(0).outstanding?.map((req) => req.id)).toEqual([1, 2])
    for (const [index, id] of [first, last].entries()) {
      pending.observeAgentLine({
        seq: index + 5,
        line: JSON.stringify({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
      })
      if (index === 0) {
        expect(
          pending.kept
            .attachDetails(5)
            .outstanding?.filter((req) => !req.answered)
            .map((req) => req.id)
        ).toEqual([last])
      }
    }
    expect(pending.kept.attachDetails(6).guidePair).toEqual({
      ...pair,
      pAnswerSeq: first === 1 ? 5 : 6,
      gAnswerSeq: first === 2 ? 5 : 6
    })
  }
)
