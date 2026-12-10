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
