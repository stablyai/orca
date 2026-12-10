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

  // #9827: a WSL host's rows, and so its records, carry its relay's `wsl:<distro>` stamp.
  it('offers a WSL host record on that WSL host’s pane, and on no other host', () => {
    const record = { ...RECORD, connectionId: 'wsl:Ubuntu' }
    const on = (pane: Partial<MirroredPane>) =>
      mirroredPaneResumeHint({ ...SAVED, record }, { ...PANE, ...pane }, {})
    expect(on({ executionHostId: 'runtime:wsl%3Aubuntu' })).toBeDefined()
    expect(on({ executionHostId: 'runtime:wsl:ubuntu' })).toBeDefined()
    expect(on({ executionHostId: 'runtime:wsl%3Adebian' })).toBeUndefined()
    expect(on({ executionHostId: 'local' })).toBeUndefined()
    expect(on({ executionHostId: 'runtime:vm-1' })).toBeUndefined()
    expect(on({ executionHostId: 'ssh:box', connectionId: 'box' })).toBeUndefined()
    expect(on({ executionHostId: undefined })).toBeUndefined()
  })
})
