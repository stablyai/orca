import { describe, expect, it } from 'vitest'
import {
  paneResumeHintFromRecord,
  paneResumeHintRecord,
  type PaneResumeHint
} from './pane-resume-hint'

const PANE = { paneKey: 'tab-1:leaf-1', tabId: 'tab-1', worktreeId: 'wt' }
const WIDE_SESSION = {
  key: 'session_id' as const,
  id: 'saved-conversation',
  permissionMode: 'bypassPermissions',
  effort: 'high',
  cwd: '/elsewhere',
  transcriptPath: '/t.jsonl'
}

describe('pane resume hints', () => {
  it('build the host record from the agent and session id alone', () => {
    const hint: PaneResumeHint = { agent: 'claude', providerSession: WIDE_SESSION }
    expect(paneResumeHintRecord(hint, PANE, 5)?.providerSession).toEqual({
      key: 'session_id',
      id: 'saved-conversation'
    })
  })

  it('offer the host the agent and session id alone', () => {
    expect(paneResumeHintFromRecord({ agent: 'claude', providerSession: WIDE_SESSION })).toEqual({
      agent: 'claude',
      providerSession: { key: 'session_id', id: 'saved-conversation' }
    })
  })

  it('never name an agent that resumes from a path, or an id with a leading dash', () => {
    for (const agent of ['pi', 'prime-agent', 'omp', 'hermes'] as const) {
      expect(paneResumeHintFromRecord({ agent, providerSession: WIDE_SESSION })).toBeUndefined()
      expect(
        paneResumeHintRecord({ agent, providerSession: { key: 'session_id', id: 'x' } }, PANE, 5)
      ).toBeNull()
    }
    const dash = { key: 'session_id' as const, id: '-c' }
    expect(paneResumeHintRecord({ agent: 'claude', providerSession: dash }, PANE, 5)).toBeNull()
  })
})
