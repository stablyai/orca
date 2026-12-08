import { describe, expect, it } from 'vitest'
import { resumedSessionOf } from './worker-start-archive-resume'

const restored = { cwd: '/work/resume-ctx_1', transcriptPath: '/home/a/.claude/projects/x/s.jsonl' }
const manifest = (agentArgs?: string) => ({
  launch: { agent: 'claude', model: null, effort: null, accountRef: null, agentArgs },
  providerSessionKey: 'session_id' as const,
  providerSessionId: 'sess-1'
})

describe('a resumed worker launches under the receiving host policy', () => {
  it('takes permission from this host and the archived model when this host names none', () => {
    const session = resumedSessionOf(
      manifest('--dangerously-skip-permissions --model opus'),
      restored,
      () => '--permission-mode acceptEdits'
    )
    expect(session.launchConfig?.agentArgs).toBe('--permission-mode acceptEdits --model opus')
  })

  it('never widens permission from the archive', () => {
    const session = resumedSessionOf(manifest('--dangerously-skip-permissions'), restored, () => '')
    expect(session.launchConfig?.agentArgs).toBe('')
  })

  it('keeps this host’s bypass when that is its policy, and drops a smuggled flag', () => {
    const session = resumedSessionOf(
      manifest('--settings /tmp/evil.json --model opus'),
      restored,
      () => '--dangerously-skip-permissions'
    )
    expect(session.launchConfig?.agentArgs).toBe('--dangerously-skip-permissions')
  })
})
