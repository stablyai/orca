import { describe, expect, it } from 'vitest'
import {
  answeredClaudeMove,
  claudeOwningResumeFolder,
  type AskedClaudeMove
} from './claude-host-account-switch'
import {
  isClaudePaneSafeForIdleSwitch,
  type ClaudeIdleSwitchSafetyInput
} from './claude-idle-switch-safety'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { ClaudeHostFolders } from '../../../../shared/agent-accounts/claude/claude-pane-account-folder'

const hostState: ClaudeHostFolders = {
  accounts: [
    {
      id: 'acct-a',
      displayName: 'Account A',
      email: 'a@example.com',
      home: '/tmp/claude-a',
      authMethod: 'subscription-oauth',
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1
    },
    {
      id: 'acct-b',
      displayName: 'Account B',
      email: 'b@example.com',
      home: '/tmp/claude-b',
      authMethod: 'subscription-oauth',
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1
    },
    {
      id: 'acct-c',
      displayName: 'Account C',
      email: 'c@example.com',
      home: '/tmp/claude-c',
      authMethod: 'subscription-oauth',
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1
    }
  ]
}

describe('answeredClaudeMove', () => {
  it('rejects an older toast answer when a later switch lands on the same target account', () => {
    const latestAsk: AskedClaudeMove = {
      askId: '3',
      ptyIds: new Set(['pty-c1', 'pty-c2']),
      change: {
        target: { runtime: 'host' },
        before: { state: hostState, accountId: 'acct-c' },
        after: { state: hostState, accountId: 'acct-b' },
        runningSessions: 'ask'
      }
    }

    // Stale toast from an earlier A -> B switch (askId '1') clicks Restart after C -> B (askId '3').
    const staleReply = answeredClaudeMove(
      latestAsk,
      {
        target: { runtime: 'host' },
        before: { state: hostState, accountId: 'acct-a' },
        after: { state: hostState, accountId: 'acct-b' },
        runningSessions: 'restart',
        answersAskFor: 'acct-b',
        answersAskId: '1'
      },
      { ...hostState, activeAccountId: 'acct-b' }
    )
    expect(staleReply).toBeUndefined()

    // Matching toast (askId '3') answers the latest Ask and returns only its captured PTYs.
    const matchingReply = answeredClaudeMove(
      latestAsk,
      {
        target: { runtime: 'host' },
        before: { state: hostState, accountId: 'acct-c' },
        after: { state: hostState, accountId: 'acct-b' },
        runningSessions: 'restart',
        answersAskFor: 'acct-b',
        answersAskId: '3'
      },
      { ...hostState, activeAccountId: 'acct-b' }
    )
    expect(matchingReply?.change.before.accountId).toBe('acct-c')
    expect(matchingReply?.change.runningSessions).toBe('restart')
    expect([...(matchingReply?.ptyIds ?? [])]).toEqual(['pty-c1', 'pty-c2'])
  })
})

describe('claudeOwningResumeFolder', () => {
  const systemDefaultHome = '/tmp/claude-default'
  const onB: Parameters<typeof claudeOwningResumeFolder>[3] = {
    ...hostState,
    systemDefaultHome,
    systemDefaultEmail: 'default@example.com',
    activeAccountId: 'acct-b'
  }
  const withAccountA = (patch: { needsSignIn?: true; runsOnSystemDefault?: true }) => ({
    ...onB,
    accounts: onB.accounts.map((account) =>
      account.id === 'acct-a' ? { ...account, ...patch } : account
    )
  })
  const owner = (
    transcriptPath: string | undefined,
    host = onB,
    restarted?: { accountId: string | null | undefined }
  ) => claudeOwningResumeFolder(restarted, transcriptPath, [], host, 'linux')

  it("resumes another account's conversation in that account's folder", () => {
    expect(owner('/tmp/claude-a/projects/ws/s.jsonl')).toEqual({
      kind: 'config-dir',
      configDir: '/tmp/claude-a'
    })
    // A restart note names the account a mover moved it to, over its old transcript.
    expect(owner('/tmp/claude-b/projects/ws/s.jsonl', onB, { accountId: 'acct-c' })).toEqual({
      kind: 'config-dir',
      configDir: '/tmp/claude-c'
    })
  })

  it('leaves the selected account, an unknown one, and an unusable one to the selection', () => {
    expect(owner('/tmp/claude-b/projects/ws/s.jsonl')).toBeUndefined()
    expect(owner(undefined)).toBeUndefined()
    expect(
      owner('/tmp/claude-a/projects/ws/s.jsonl', onB, { accountId: undefined })
    ).toBeUndefined()
    expect(owner('/tmp/claude-a/projects/ws/s.jsonl', withAccountA({ needsSignIn: true }))).toBe(
      undefined
    )
    expect(owner(undefined, onB, { accountId: 'acct-removed' })).toBeUndefined()
  })

  it('leaves a System default conversation to the selection while System default is signed out', () => {
    const signedOut = { ...onB, systemDefaultEmail: undefined }
    expect(owner(`${systemDefaultHome}/projects/ws/s.jsonl`, signedOut)).toBeUndefined()
  })

  it('resumes a System default conversation in System default whenever an account is selected', () => {
    const transcript = `${systemDefaultHome}/projects/ws/s.jsonl`
    expect(owner(transcript)).toEqual({ kind: 'system-default' })
    // Signed in to B's own login, the default folder still is not B's folder, which lacks the transcript.
    const sameLoginAsB = {
      ...onB,
      accounts: onB.accounts.map((account) =>
        account.id === 'acct-b' ? { ...account, organizationUuid: 'org-b' } : account
      ),
      systemDefaultEmail: 'b@example.com',
      systemDefaultOrganizationUuid: 'org-b'
    }
    expect(owner(transcript, sameLoginAsB)).toEqual({ kind: 'system-default' })
    expect(
      owner(undefined, withAccountA({ runsOnSystemDefault: true }), { accountId: 'acct-a' })
    ).toEqual({ kind: 'system-default' })
  })

  it('leaves a System default conversation alone when the selection launches System default', () => {
    const transcript = `${systemDefaultHome}/projects/ws/s.jsonl`
    expect(owner(transcript, { ...onB, activeAccountId: null })).toBeUndefined()
    const selectedOnDefault = {
      ...withAccountA({ runsOnSystemDefault: true }),
      activeAccountId: 'acct-a'
    }
    expect(owner(transcript, selectedOnDefault)).toBeUndefined()
  })

  it("resumes an unmanaged folder's conversation in that folder, as spelled", () => {
    expect(owner('/opt/Own-Claude/projects/ws/s.jsonl')).toEqual({
      kind: 'config-dir',
      configDir: '/opt/Own-Claude'
    })
  })
})

describe('isClaudePaneSafeForIdleSwitch', () => {
  const baseRow = (overrides: Partial<AgentStatusIpcPayload> = {}): AgentStatusIpcPayload => ({
    paneKey: 'tab-1:leaf-1',
    connectionId: null,
    state: 'done',
    prompt: 'fix bug',
    agentType: 'claude',
    terminalHandle: 'handle-1',
    providerSession: { key: 'session_id', id: 'sess-1' },
    receivedAt: 5000,
    stateStartedAt: 5000,
    turnStartedAt: 2000,
    observation: {
      origin: 'hook',
      authorityId: 'auth-1',
      incarnation: 1,
      revision: 10,
      observedAt: 5000,
      kind: 'transition'
    },
    ...overrides
  })

  const baseInput = (
    overrides: Partial<ClaudeIdleSwitchSafetyInput> = {}
  ): ClaudeIdleSwitchSafetyInput => ({
    row: baseRow(),
    sessionId: 'sess-1',
    terminalHandle: 'handle-1',
    phase: 'done',
    shownRemotely: false,
    hasActiveDispatch: false,
    lastDrivingInputAt: null,
    heldMailNoticeAt: null,
    processStartedAt: 1000,
    hasComposerDraft: false,
    screenHydrationPending: false,
    ...overrides
  })

  it('allows a clean idle hook done row and rejects unproven, busy, or non-hook rows', () => {
    expect(isClaudePaneSafeForIdleSwitch(baseInput())).toBe(true)
    expect(isClaudePaneSafeForIdleSwitch(baseInput({ row: undefined }))).toBe(false)
    expect(isClaudePaneSafeForIdleSwitch(baseInput({ row: baseRow({ state: 'working' }) }))).toBe(
      false
    )
    expect(isClaudePaneSafeForIdleSwitch(baseInput({ phase: 'working' }))).toBe(false)
    expect(
      isClaudePaneSafeForIdleSwitch(
        baseInput({
          row: baseRow({
            mainAgent: { state: 'done', outcome: 'cancellation', stateStartedAt: 5000 }
          })
        })
      )
    ).toBe(false)
    expect(
      isClaudePaneSafeForIdleSwitch(
        baseInput({ row: baseRow({ mainAgent: { state: 'working', stateStartedAt: 4000 } }) })
      )
    ).toBe(false)
    expect(
      isClaudePaneSafeForIdleSwitch(baseInput({ row: baseRow({ executionHost: 'shared' }) }))
    ).toBe(false)
    expect(isClaudePaneSafeForIdleSwitch(baseInput({ row: baseRow({ isReplay: true }) }))).toBe(
      false
    )
    expect(
      isClaudePaneSafeForIdleSwitch(baseInput({ row: baseRow({ restoredUnconfirmed: true }) }))
    ).toBe(false)
    expect(
      isClaudePaneSafeForIdleSwitch(
        baseInput({
          row: baseRow({
            observation: {
              origin: 'launch',
              authorityId: 'auth-1',
              incarnation: 1,
              revision: 1,
              observedAt: 5000,
              kind: 'identity-only'
            },
            providerSessionOnly: true
          })
        })
      )
    ).toBe(false)
    expect(
      isClaudePaneSafeForIdleSwitch(
        baseInput({ row: baseRow({ backgroundCommands: ['pnpm test'] }) })
      )
    ).toBe(false)
    expect(
      isClaudePaneSafeForIdleSwitch(
        baseInput({ row: baseRow({ claudeTaskWakeupPending: 'notification' }) })
      )
    ).toBe(false)
    expect(
      isClaudePaneSafeForIdleSwitch(baseInput({ row: baseRow({ interactivePrompt: '{"q":1}' }) }))
    ).toBe(false)
    expect(
      isClaudePaneSafeForIdleSwitch(
        baseInput({
          row: baseRow({
            subagents: [{ id: 'sub-1', state: 'working', startedAt: 4000 }]
          })
        })
      )
    ).toBe(false)
  })

  it('accepts a hidden hook done row only when tied to the live handle and process', () => {
    expect(
      isClaudePaneSafeForIdleSwitch(baseInput({ row: baseRow({ providerSessionOnly: true }) }))
    ).toBe(true)
    expect(
      isClaudePaneSafeForIdleSwitch(
        baseInput({ row: baseRow({ providerSessionOnly: true, terminalHandle: 'other-handle' }) })
      )
    ).toBe(false)
    expect(
      isClaudePaneSafeForIdleSwitch(
        baseInput({
          row: baseRow({ providerSessionOnly: true, stateStartedAt: 900 }),
          processStartedAt: 1000
        })
      )
    ).toBe(false)
  })

  it('blocks unsettled dispatch, remote viewers, drafts, mid/post-turn input, and restoring screens', () => {
    expect(isClaudePaneSafeForIdleSwitch(baseInput({ hasActiveDispatch: true }))).toBe(false)
    expect(
      isClaudePaneSafeForIdleSwitch(
        baseInput({
          row: baseRow({
            orchestration: { taskId: 't1', dispatchId: 'd1', dispatchStatus: 'dispatched' }
          })
        })
      )
    ).toBe(false)
    expect(
      isClaudePaneSafeForIdleSwitch(
        baseInput({
          row: baseRow({
            orchestration: { taskId: 't1', dispatchId: 'd1', dispatchStatus: 'completed' }
          })
        })
      )
    ).toBe(true)
    expect(isClaudePaneSafeForIdleSwitch(baseInput({ shownRemotely: true }))).toBe(false)
    expect(isClaudePaneSafeForIdleSwitch(baseInput({ hasComposerDraft: true }))).toBe(false)
    expect(isClaudePaneSafeForIdleSwitch(baseInput({ lastDrivingInputAt: 1999 }))).toBe(true)
    expect(isClaudePaneSafeForIdleSwitch(baseInput({ lastDrivingInputAt: 2000 }))).toBe(false)
    expect(isClaudePaneSafeForIdleSwitch(baseInput({ lastDrivingInputAt: 5500 }))).toBe(false)
    expect(isClaudePaneSafeForIdleSwitch(baseInput({ heldMailNoticeAt: 2000 }))).toBe(false)
    expect(
      isClaudePaneSafeForIdleSwitch(
        baseInput({ row: baseRow({ turnStartedAt: undefined }), lastDrivingInputAt: 1500 })
      )
    ).toBe(false)
    expect(
      isClaudePaneSafeForIdleSwitch(
        baseInput({ processStartedAt: null, screenHydrationPending: true })
      )
    ).toBe(false)
  })
})
