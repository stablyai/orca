import { describe, expect, it } from 'vitest'
import { mirroredPaneResumeHint } from './mirrored-pane-resume-hint'
import type { SleepingAgentSessionRecord } from '../../../../../../shared/agent-session/lifecycle/agent-session-resume'

const RECORD: SleepingAgentSessionRecord = {
  paneKey: 'web-terminal-x:leaf-1',
  worktreeId: 'wt',
  agent: 'claude',
  providerSession: {
    key: 'session_id',
    id: 'saved-conversation',
    transcriptPath: '/home/u/.claude/t.jsonl',
    cwd: '/home/u/repo'
  },
  prompt: '',
  state: 'done',
  capturedAt: 1,
  updatedAt: 1,
  origin: 'live'
}
const SAVED = { paneKey: RECORD.paneKey, record: RECORD }

describe('the hint a mirrored pane offers its host', () => {
  it('names only the agent and session id of the saved conversation', () => {
    expect(mirroredPaneResumeHint(SAVED, RECORD.paneKey, {})).toEqual({
      agent: 'claude',
      providerSession: { key: 'session_id', id: 'saved-conversation' }
    })
  })

  it('offers nothing once this client saw the agent exit to the shell', () => {
    const exited = { [RECORD.paneKey]: { agent: null, shellForeground: true } }
    expect(mirroredPaneResumeHint(SAVED, RECORD.paneKey, exited)).toBeUndefined()
    const runningAgent = { [RECORD.paneKey]: { agent: 'claude' as const, shellForeground: false } }
    expect(mirroredPaneResumeHint(SAVED, RECORD.paneKey, runningAgent)).toBeDefined()
  })

  it('offers nothing without a saved record', () => {
    expect(mirroredPaneResumeHint(null, RECORD.paneKey, {})).toBeUndefined()
  })
})
