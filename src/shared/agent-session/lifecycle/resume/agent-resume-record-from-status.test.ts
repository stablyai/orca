import { describe, expect, it } from 'vitest'
import type { SleepingAgentSessionRecord } from '../agent-session-resume'
import {
  capturedResumeRecord,
  liveResumeRecordChange,
  type ResumeRecordStatus
} from './agent-resume-record-from-status'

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

  it('keeps the Agent Sleep record and updates its cwd when a finished turn reports one', () => {
    const live = {
      ...slept,
      origin: 'live' as const,
      providerSession: { key: 'session_id' as const, id: 'session-a', cwd: '/repo/packages/app' }
    }
    expect(liveResumeRecordChange(slept, live, doneClaude)).toEqual({
      set: {
        ...slept,
        providerSession: { key: 'session_id', id: 'session-a', cwd: '/repo/packages/app' }
      }
    })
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

describe('capturedResumeRecord periodic no-op gating', () => {
  const existing: SleepingAgentSessionRecord = {
    paneKey: 'tab-1:1',
    tabId: 'tab-1',
    worktreeId: 'wt-1',
    agent: 'claude',
    providerSession: { key: 'session_id', id: 'session-a', effort: 'medium' },
    connectionId: null,
    prompt: 'initial prompt',
    state: 'working',
    capturedAt: 61_000,
    updatedAt: 1_000,
    terminalTitle: 'Claude',
    lastAssistantMessage: 'working on it',
    origin: 'live'
  }

  const baseEntry: ResumeRecordStatus = {
    paneKey: 'tab-1:1',
    agentType: 'claude',
    state: 'working',
    prompt: 'initial prompt',
    updatedAt: 1_000,
    providerSession: { key: 'session_id', id: 'session-a', effort: 'medium' },
    connectionId: null,
    terminalTitle: 'Claude',
    lastAssistantMessage: 'working on it',
    worktreeId: 'wt-1'
  }

  const capture = (
    mode: 'periodic' | 'quit',
    entryOverrides: Partial<ResumeRecordStatus> = {},
    existingRecord: SleepingAgentSessionRecord | undefined = existing,
    launchConfig?: SleepingAgentSessionRecord['launchConfig'],
    capturedAt = 61_000
  ) =>
    capturedResumeRecord({
      entry: { ...baseEntry, ...entryOverrides },
      existing: existingRecord,
      mode,
      capturedAt,
      worktreeIdOf: () => 'wt-1',
      tabOf: () => ({ id: 'tab-1', title: 'Claude' }),
      launchConfigOf: () => launchConfig
    })

  it('returns null in periodic mode when only timestamps or turn text change', () => {
    expect(
      capture('periodic', {
        updatedAt: 60_500,
        prompt: 'newer prompt',
        terminalTitle: 'Claude - editing',
        lastAssistantMessage: 'still working'
      })
    ).toBeNull()
  })

  it.each([10_000, 1_800_000])(
    'repairs a stale checkpoint once when the replacement gap is %i ms',
    (gap) => {
      const stale = { ...existing, capturedAt: existing.updatedAt + 1_860_000 }
      const updatedAt = 1_901_000
      const capturedAt = updatedAt + gap
      expect(capture('periodic', { updatedAt }, stale, undefined, updatedAt + 1_800_001)).toBeNull()
      const healed = capture('periodic', { updatedAt }, stale, undefined, capturedAt)
      expect(healed).toMatchObject({ capturedAt, updatedAt })
      expect(
        capture('periodic', { updatedAt: 3_751_000 }, healed!, undefined, 3_761_000)
      ).toBeNull()
    }
  )

  it('still updates in periodic mode when resumable identity or settings change', () => {
    expect(capture('periodic', { state: 'waiting' })?.state).toBe('waiting')
    expect(
      capture('periodic', {
        providerSession: { key: 'session_id', id: 'session-a', effort: 'high' }
      })?.providerSession.effort
    ).toBe('high')
    expect(
      capture('periodic', {
        providerSession: {
          key: 'session_id',
          id: 'session-a',
          effort: 'medium',
          cwd: '/repo/packages/app'
        }
      })?.providerSession.cwd
    ).toBe('/repo/packages/app')
  })

  it('records a connection change with unchanged status time', () => {
    expect(capture('periodic', { connectionId: 'ssh-1' })?.connectionId).toBe('ssh-1')
  })

  it('records changes to the launch recipe', () => {
    expect(
      capture('periodic', {}, existing, {
        agentArgs: '--model opus',
        agentEnv: {}
      })?.launchConfig?.agentArgs
    ).toBe('--model opus')
  })

  it('still captures full fields on quit', () => {
    const quit = capture('quit', {
      updatedAt: 60_500,
      prompt: 'final prompt',
      lastAssistantMessage: 'final reply'
    })
    expect(quit).toMatchObject({
      origin: 'quit',
      capturedAt: 61_000,
      updatedAt: 60_500,
      prompt: 'final prompt',
      lastAssistantMessage: 'final reply'
    })
  })

  it('updates a quit record when resume settings change without a timestamp change', () => {
    const existingQuit: SleepingAgentSessionRecord = {
      ...existing,
      origin: 'quit',
      providerSession: {
        key: 'session_id',
        id: 'session-a',
        cwd: '/repo',
        effort: 'medium',
        permissionMode: 'default'
      }
    }
    expect(
      capture(
        'quit',
        {
          providerSession: {
            key: 'session_id',
            id: 'session-a',
            cwd: '/repo/packages/app',
            effort: 'high',
            permissionMode: 'plan'
          }
        },
        existingQuit
      )?.providerSession
    ).toEqual({
      key: 'session_id',
      id: 'session-a',
      cwd: '/repo/packages/app',
      effort: 'high',
      permissionMode: 'plan'
    })
  })

  it('preserves cwd and permissionMode updates on mirrored finished sessions', () => {
    const mirrored = capturedResumeRecord({
      entry: {
        ...baseEntry,
        state: 'done',
        providerSession: {
          key: 'session_id',
          id: 'session-a',
          cwd: '/repo/packages/app',
          effort: 'medium',
          permissionMode: 'plan'
        }
      },
      existing,
      mode: 'periodic',
      capturedAt: 61_000,
      worktreeIdOf: () => 'wt-1',
      tabOf: () => ({ id: 'tab-1', title: 'Claude' }),
      launchConfigOf: () => undefined,
      keepsFinishedSession: true
    })
    expect(mirrored).toEqual({
      ...existing,
      providerSession: {
        key: 'session_id',
        id: 'session-a',
        cwd: '/repo/packages/app',
        effort: 'medium',
        permissionMode: 'plan'
      }
    })
  })
})
