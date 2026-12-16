import { describe, expect, it } from 'vitest'
import {
  answeredClaudeMove,
  claudeHostAccountSwitch,
  claudeOwningResumeFolder,
  claudePaneStillNeedsMove,
  type AskedClaudeMove
} from './claude-host-account-switch'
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

// A pane moved across organizations stops at "This session belongs to another account" (#62271).
it('never moves a pane to an account in another organization', () => {
  const state: ClaudeHostFolders = {
    ...hostState,
    accounts: hostState.accounts.map((account, index) => ({
      ...account,
      organizationUuid: index === 2 ? 'org-other' : 'org-same'
    }))
  }
  const toB = (to: string) =>
    claudeHostAccountSwitch({
      target: { runtime: 'host' },
      before: { state, accountId: 'acct-a' },
      after: { state, accountId: to }
    }).crossesOrganization({ kind: 'account', accountId: 'acct-a' })
  expect(toB('acct-b')).toBe(false)
  expect(toB('acct-c')).toBe(true)
})

describe('claudePaneStillNeedsMove', () => {
  const withOrganizations: ClaudeHostFolders & { activeAccountId: string | null } = {
    activeAccountId: 'acct-c',
    accounts: hostState.accounts.map((account) => ({
      ...account,
      organizationUuid: account.id === 'acct-c' ? 'org-2' : 'org-1'
    }))
  }

  it('stops a queued move once the selection lands in another organization', () => {
    const onA = { accountId: 'acct-a' }
    expect(claudePaneStillNeedsMove(onA, undefined, [], withOrganizations)).toBe(false)
    expect(
      claudePaneStillNeedsMove(onA, undefined, [], {
        ...withOrganizations,
        activeAccountId: 'acct-b'
      })
    ).toBe(true)
  })
})
