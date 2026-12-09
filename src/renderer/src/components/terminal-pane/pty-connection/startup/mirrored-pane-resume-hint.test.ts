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
    cwd: '/home/u/repo',
    permissionMode: 'bypassPermissions'
  },
  prompt: '',
  state: 'done',
  capturedAt: 1,
  updatedAt: 1,
  origin: 'live'
}
const SAVED = { paneKey: RECORD.paneKey, record: RECORD }
const PANE = {
  paneKey: RECORD.paneKey,
  tabId: 'web-terminal-x',
  worktreeId: 'wt',
  connectionId: null
}

describe('the hint a mirrored pane offers its host', () => {
  it('names only the agent and session id of the saved conversation', () => {
    expect(mirroredPaneResumeHint(SAVED, PANE, {})).toEqual({
      agent: 'claude',
      providerSession: { key: 'session_id', id: 'saved-conversation' }
    })
  })

  it('offers nothing once this client saw the agent exit to the shell', () => {
    const exited = { [RECORD.paneKey]: { agent: null, shellForeground: true } }
    expect(mirroredPaneResumeHint(SAVED, PANE, exited)).toBeUndefined()
    const runningAgent = { [RECORD.paneKey]: { agent: 'claude' as const, shellForeground: false } }
    expect(mirroredPaneResumeHint(SAVED, PANE, runningAgent)).toBeDefined()
  })

  it('offers nothing without a saved record', () => {
    expect(mirroredPaneResumeHint(null, PANE, {})).toBeUndefined()
  })

  it('offers nothing for a record saved for another host, worktree or tab', () => {
    const other = (record: Partial<SleepingAgentSessionRecord>) =>
      mirroredPaneResumeHint({ ...SAVED, record: { ...RECORD, ...record } }, PANE, {})
    expect(other({ connectionId: 'ssh-1' })).toBeUndefined()
    expect(other({ worktreeId: 'wt-other' })).toBeUndefined()
    expect(other({ tabId: 'web-terminal-other' })).toBeUndefined()
    expect(other({ tabId: 'web-terminal-x', connectionId: null })).toBeDefined()
  })
})
