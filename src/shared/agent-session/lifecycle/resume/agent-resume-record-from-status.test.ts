import { resolveResumeLaunchRecipe } from '../../../agent-launch/choices/resume-launch-recipe'
import { repeatsSleptReport } from '../../../workspace-layout/commands/workspace-layout-process-commands'
import { describe, expect, it } from 'vitest'
import { syncCustomCliProcessConfigs } from '#shared/agent-status/process/custom-cli-process-registry'
import type { SleepingAgentSessionRecord } from '../agent-session-resume'
import {
  capturedResumeRecord,
  liveResumeRecord,
  liveResumeRecordChange,
  savedConversationAccount,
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

describe('an ended launch', () => {
  const record = {
    ...slept,
    agent: 'opencode' as const,
    restoreOnTabOpenOnly: true,
    launchConfig: {
      agentCommand: 'custom',
      agentArgs: '--model x',
      agentEnv: { ORCA_DATA_ACCOUNT_ID: 'account-a', HTTPS_PROXY: 'old', OTHER: 'private' }
    }
  }
  const status = { agentType: record.agent, providerSession: record.providerSession }
  const account = savedConversationAccount(record, status)

  it('drops the late account-only copy of a stopped pane’s report', () => {
    const copy = { ...record, origin: 'live' as const, launchConfig: account }
    expect(repeatsSleptReport(record, 'pty', copy, () => false)).toBe(true)
    expect(repeatsSleptReport(record, 'pty', copy, () => true)).toBe(false)
  })

  it('wakes with the same account and only current connection settings', () => {
    const settings = {
      agentDefaultEnv: {
        opencode: {
          HTTPS_PROXY: 'current',
          NODE_EXTRA_CA_CERTS: '/ca',
          OPENCODE_PERMISSION: 'allow'
        }
      }
    }
    expect(
      resolveResumeLaunchRecipe(account, record.agent, record.providerSession, settings)
    ).toEqual({
      agentArgs: '',
      agentEnv: {
        ORCA_DATA_ACCOUNT_ID: 'account-a',
        HTTPS_PROXY: 'current',
        NODE_EXTRA_CA_CERTS: '/ca'
      }
    })
  })

  it('does not grant a hand-typed launch previous arguments or permissions', () => {
    const settings = {
      agentDefaultArgs: { opencode: '--model y' },
      agentDefaultEnv: { opencode: { OPENCODE_PERMISSION: 'allow' } }
    }
    expect(
      resolveResumeLaunchRecipe(account, record.agent, record.providerSession, settings)
    ).toEqual({
      agentArgs: '',
      agentEnv: { ORCA_DATA_ACCOUNT_ID: 'account-a' }
    })
  })
})

describe('liveResumeRecordChange', () => {
  it('keeps an Agent Sleep record when its finished turn is checkpointed again', () => {
    const live = { ...slept, origin: 'live' as const, capturedAt: 100, updatedAt: 100 }
    expect(liveResumeRecordChange(slept, live, doneClaude)).toBeNull()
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

  it.each([
    ['another agent', { agentType: 'codex' as const, state: 'done' as const }, false],
    ['a working status', { ...doneClaude, state: 'working' as const }, false],
    ['a session boundary', { ...doneClaude, sessionBoundary: true }, false],
    ['a reset conversation', doneClaude, true]
  ])('still clears it for %s', (_name, status, conversationReset) => {
    expect(liveResumeRecordChange(record, null, status, conversationReset)).toBe('clear')
  })
})

describe('a custom Claude agent whose status preset changed while it runs', () => {
  const launchConfig = {
    agentArgs: '',
    agentEnv: { ORCA_CUSTOM_CLI_AGENT_ID: 'my-claude', ORCA_CUSTOM_CLAUDE_OWN_LOGIN: '1' }
  }
  const record = { ...slept, origin: 'live' as const, launchConfig }
  const status: ResumeRecordStatus = {
    paneKey: 'tab-1:1',
    agentType: 'my-claude',
    harness: 'claude',
    state: 'working',
    prompt: 'next',
    updatedAt: 300,
    providerSession: slept.providerSession
  }
  const changeAfterPresetNone = (entry: ResumeRecordStatus) => {
    syncCustomCliProcessConfigs([
      { id: 'my-claude', name: 'My Claude', command: 'my-claude', args: [], hookPreset: 'none' }
    ])
    try {
      const live = liveResumeRecord({
        entry,
        retainsResumableIdentity: false,
        worktreeIdOf: () => 'wt-1',
        tabOf: () => ({ id: 'tab-1' }),
        capturedAt: entry.updatedAt,
        launchConfig
      })
      return liveResumeRecordChange(record, live, entry)
    } finally {
      syncCustomCliProcessConfigs([])
    }
  }

  it('keeps its record, as the same custom agent on its own login', () => {
    expect(changeAfterPresetNone(status)).toMatchObject({
      set: { agent: 'claude', providerSession: { id: 'session-a' }, launchConfig }
    })
    expect(
      changeAfterPresetNone({ ...status, state: 'done', providerSession: undefined })
    ).toBeNull()
  })

  it('still clears it when the session ends or another agent reports', () => {
    expect(
      changeAfterPresetNone({
        ...status,
        state: 'done',
        providerSession: undefined,
        sessionBoundary: true
      })
    ).toBe('clear')
    expect(changeAfterPresetNone({ ...status, harness: undefined })).toBe('clear')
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
})
