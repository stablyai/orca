import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { claudeRestoredItemBody } from '../../../claude/transcripts/claude-transcript-item-reader'
import { journalPayload, journalToolPayload } from '../item-lifecycle/journal-payload-bounds'
import { capJournalToolOutput } from './journal-tool-output-cap'

function toolItem(head: string): AgentJournalRenderItem {
  return {
    itemId: 'tool-1',
    revision: 2,
    sequence: 3,
    observedAt: 0,
    body: {
      kind: 'tool-call',
      name: 'Bash',
      state: 'completed',
      input: {},
      output: { head, byteLength: Buffer.byteLength(head), digest: 'd1', truncated: false }
    }
  }
}

describe('capJournalToolOutput', () => {
  it('saves at most 64 KiB of whole characters, start and end kept', () => {
    // Four-byte characters straddle every byte boundary a naive cut would pick.
    const text = `START${'😀'.repeat(40_000)}END`
    const capped = capJournalToolOutput(toolItem(text), undefined)
    const output = capped.body.kind === 'tool-call' ? capped.body.output! : null
    expect(Buffer.byteLength(output!.head)).toBeLessThanOrEqual(64 * 1024)
    expect(output!.head.startsWith('START')).toBe(true)
    expect(output!.head.endsWith('END')).toBe(true)
    expect(output!.head).not.toContain('�')
    expect(output!.truncated).toBe(true)
    expect(output!.byteLength).toBe(Buffer.byteLength(text))
    expect(capJournalToolOutput(capped, undefined)).toBe(capped)
  })

  it('never cuts an output an earlier revision saved whole', () => {
    const whole = toolItem('x'.repeat(200 * 1024))
    expect(capJournalToolOutput(whole, whole)).toBe(whole)
  })

  it('restores an unchanged Claude output over its saved cut copy as the same body', () => {
    const whole = `${'row\n'.repeat(60_000)}end`
    const written = toolItem(whole)
    if (written.body.kind !== 'tool-call') {
      throw new Error('not a tool call')
    }
    const transcript = { ...written.body, output: journalPayload(whole) }
    const saved = capJournalToolOutput({ ...written, body: transcript }, undefined)
    expect(claudeRestoredItemBody(transcript, saved.body)).toEqual(saved.body)
  })

  it("recovers a running call's preview to its completed output, under the cap or over it", () => {
    for (const whole of [`${'row\n'.repeat(5_000)}tail`, `${'row\n'.repeat(60_000)}tail`]) {
      const written = toolItem(whole)
      if (written.body.kind !== 'tool-call') {
        throw new Error('not a tool call')
      }
      const running = {
        ...written.body,
        state: 'running' as const,
        output: journalToolPayload(whole, true)
      }
      const completed = { ...written.body, output: journalPayload(whole) }
      expect(running.output.truncated).toBe(true)
      expect(claudeRestoredItemBody(completed, running)).toMatchObject({ output: completed.output })
    }
  })
})
