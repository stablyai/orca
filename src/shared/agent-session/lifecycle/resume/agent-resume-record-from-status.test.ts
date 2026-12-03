import { describe, expect, it } from 'vitest'
import type { SleepingAgentSessionRecord } from '../agent-session-resume'
import { liveResumeRecordChange } from './agent-resume-record-from-status'

const slept: SleepingAgentSessionRecord = {
  paneKey: 'tab-1:1',
  tabId: 'tab-1',
  worktreeId: 'wt-1',
  agent: 'claude',
  providerSession: { key: 'session_id', id: 'session-a' },
  prompt: '',
  state: 'done',
  capturedAt: 200,
  updatedAt: 200,
  origin: 'worktree-sleep'
}

const doneClaude = { agentType: 'claude' as const, state: 'done' as const }

describe('liveResumeRecordChange', () => {
  it('keeps an Agent Sleep record when its finished turn is checkpointed again', () => {
    const live = { ...slept, origin: 'live' as const, capturedAt: 100, updatedAt: 100 }
    expect(liveResumeRecordChange(slept, live, doneClaude)).toBeNull()
  })

  it("keeps the Agent Sleep record but takes a finished turn's changed effort", () => {
    const live = {
      ...slept,
      origin: 'live' as const,
      providerSession: { key: 'session_id' as const, id: 'session-a', effort: 'high' }
    }
    expect(liveResumeRecordChange(slept, live, doneClaude)).toEqual({
      set: { ...slept, providerSession: { key: 'session_id', id: 'session-a', effort: 'high' } }
    })
  })

  it('keeps the account a slept conversation ran on when its finished turn lost it', () => {
    const pinned = {
      ...slept,
      launchConfig: { agentArgs: '', agentEnv: {}, claudeAccountId: 'acct-b' }
    }
    const live = {
      ...slept,
      origin: 'live' as const,
      launchConfig: { agentArgs: '--model opus', agentEnv: {} }
    }
    expect(liveResumeRecordChange(pinned, live, doneClaude)).toEqual({
      set: {
        ...slept,
        launchConfig: { agentArgs: '--model opus', agentEnv: {}, claudeAccountId: 'acct-b' }
      }
    })
    expect(liveResumeRecordChange(pinned, { ...slept, origin: 'live' }, doneClaude)).toBeNull()
  })

  it('replaces it once the same conversation is working again', () => {
    const live = { ...slept, origin: 'live' as const, state: 'working' as const }
    expect(liveResumeRecordChange(slept, live, doneClaude)).toEqual({ set: live })
  })

  it('replaces it for a different conversation', () => {
    const live = {
      ...slept,
      origin: 'live' as const,
      providerSession: { key: 'session_id' as const, id: 'session-b' }
    }
    expect(liveResumeRecordChange(slept, live, doneClaude)).toEqual({ set: live })
  })
})

describe('a done status that names no session', () => {
  const record = { ...slept, origin: 'live' as const }

  it('keeps the pane record', () => {
    expect(liveResumeRecordChange(record, null, doneClaude)).toBeNull()
  })

  it('keeps an OpenCode 2 record when OSC reports the agent as opencode', () => {
    const opencode2 = { ...record, agent: 'opencode2' as const }
    expect(
      liveResumeRecordChange(opencode2, null, { agentType: 'opencode', state: 'done' })
    ).toBeNull()
  })

  it.each([
    ['another agent', { agentType: 'codex' as const, state: 'done' as const }, false],
    ['a working status', { ...doneClaude, state: 'working' as const }, false],
    ['a session boundary', { ...doneClaude, sessionBoundary: true }, false],
    ['a reset conversation', doneClaude, true]
  ])('still clears it for %s', (_name, status, conversationReset) => {
    expect(liveResumeRecordChange(record, null, status, conversationReset)).toBe('clear')
  })
})
