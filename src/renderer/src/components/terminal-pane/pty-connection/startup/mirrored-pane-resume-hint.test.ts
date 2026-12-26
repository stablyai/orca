import { describe, expect, it } from 'vitest'
import { mirroredPaneResumeHint, type MirroredPane } from './mirrored-pane-resume-hint'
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
const PANE: MirroredPane = {
  paneKey: RECORD.paneKey,
  tabId: 'web-terminal-x',
  worktreeId: 'wt',
  connectionId: null,
  executionHostId: 'local'
}

describe('the hint a mirrored pane offers its host', () => {
  it('offers nothing for a record saved for another host, worktree or tab', () => {
    const other = (record: Partial<SleepingAgentSessionRecord>) =>
      mirroredPaneResumeHint({ ...SAVED, record: { ...RECORD, ...record } }, PANE, {})
    expect(other({ connectionId: 'ssh-1' })).toBeUndefined()
    expect(other({ worktreeId: 'wt-other' })).toBeUndefined()
    expect(other({ tabId: 'web-terminal-other' })).toBeUndefined()
    expect(other({ tabId: 'web-terminal-x', connectionId: null })).toBeDefined()
  })

  // A paired server's own panes carry the environment id this client knows the server by.
  it('offers a paired host’s record on that host’s pane, and on no other host', () => {
    const record = { ...RECORD, connectionId: 'env-a' }
    const on = (pane: Partial<MirroredPane>) =>
      mirroredPaneResumeHint({ ...SAVED, record }, { ...PANE, ...pane }, {})
    expect(on({ executionHostId: 'runtime:env-a' })).toBeDefined()
    expect(on({ executionHostId: 'runtime:env-b' })).toBeUndefined()
    expect(on({ executionHostId: 'runtime:env-a', connectionId: 'box' })).toBeUndefined()
    expect(on({ executionHostId: 'local' })).toBeUndefined()
  })
})
