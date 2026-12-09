import { describe, expect, it } from 'vitest'
import {
  buildAgentSessionContinuationPrompt,
  hasFullAgentSessionContext,
  resolveAgentSessionContinuationTranscriptPath
} from './agent-session-continuation'

describe('agent-session-continuation', () => {
  it('rejects ZCode SQLite row references on POSIX and Windows paths', () => {
    expect(
      resolveAgentSessionContinuationTranscriptPath({
        sourceAgent: 'zcode',
        transcriptPath: '/Users/alice/.zcode/cli/db/db.sqlite#session-123'
      })
    ).toBeNull()

    expect(
      resolveAgentSessionContinuationTranscriptPath({
        sourceAgent: 'zcode',
        transcriptPath: 'C:\\Users\\alice\\.zcode\\cli\\db\\db.sqlite#session-123'
      })
    ).toBeNull()

    expect(
      resolveAgentSessionContinuationTranscriptPath({
        sourceAgent: 'zcode',
        transcriptPath: '/tmp/orca/zcode-handoff-snapshot.md'
      })
    ).toBe('/tmp/orca/zcode-handoff-snapshot.md')
  })

  it('treats ZCode SQLite row references as unavailable full context and falls back to captured text', () => {
    const source = {
      sourceAgent: 'zcode' as const,
      transcriptPath: '/Users/alice/.zcode/cli/db/db.sqlite#session-123',
      capturedText: 'Captured ZCode terminal context'
    }

    expect(hasFullAgentSessionContext(source)).toBe(false)
    expect(buildAgentSessionContinuationPrompt(source, 'full')).toBeNull()

    const focusedPrompt = buildAgentSessionContinuationPrompt(source, 'focused')
    expect(focusedPrompt).not.toBeNull()
    expect(focusedPrompt).toContain('Captured ZCode terminal context')
    expect(focusedPrompt).not.toContain('db.sqlite')
  })
})
