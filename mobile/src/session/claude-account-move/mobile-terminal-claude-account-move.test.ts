import { describe, expect, it, vi } from 'vitest'
import { SESSION_TABS_CLAUDE_ACCOUNT_MOVE_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import type { AccountsSnapshot } from '../../accounts/accounts-snapshot'
import type { MobileSessionTab } from '../tabs/mobile-session-tabs'
import type { UnvalidatedRpcRequestPort } from '../../transport/rpc/unvalidated-rpc-request-port'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import {
  CLAUDE_SYSTEM_DEFAULT_CHOICE,
  getMobileTerminalClaudeAccountMoveActions,
  mobileClaudeAccountChoiceOf,
  mobileClaudeAccountChoices,
  moveMobileTerminalClaudeAccount,
  readMobileClaudeSessionAccount,
  resolveMobileTerminalClaudeAccountMove
} from './mobile-terminal-claude-account-move'

const t = (_key: string, fallback: string) => fallback

function claudeTab(
  agentType: 'claude' | 'codex' = 'claude',
  sessionId: string | null = 'session-1'
): MobileSessionTab {
  return {
    type: 'terminal',
    id: 'tab-1',
    isActive: true,
    title: 'Claude',
    terminal: 'term-1',
    agentStatus: {
      agentType,
      paneKey: 'tab-1:leaf-1',
      state: 'done',
      prompt: '',
      updatedAt: 1,
      stateStartedAt: 1,
      stateHistory: [],
      worktreeId: 'wt-1',
      ...(sessionId
        ? {
            providerSession: {
              key: 'session_id' as const,
              id: sessionId,
              transcriptPath: '/home/me/.orca/claude-profiles/a/projects/ws/session-1.jsonl'
            }
          }
        : {})
    }
  }
}

const claude: AccountsSnapshot['claude'] = {
  accounts: [
    { id: 'a', email: 'a@example.com', home: '/home/me/.orca/claude-profiles/a' },
    { id: 'b', email: 'b@example.com', displayName: 'Work', needsSignIn: true },
    { id: 'w', email: 'w@example.com', managedAuthRuntime: 'wsl' }
  ],
  activeAccountId: 'a',
  systemDefaultHome: '/home/me/.claude'
}

const capable = [SESSION_TABS_CLAUDE_ACCOUNT_MOVE_RUNTIME_CAPABILITY]

describe('resolveMobileTerminalClaudeAccountMove', () => {
  it('offers the move for a Claude terminal with a conversation on the paired computer', () => {
    expect(
      resolveMobileTerminalClaudeAccountMove({
        tab: claudeTab(),
        hostCapabilities: capable,
        workspaceOnPairedHost: true
      })
    ).toEqual({ paneKey: 'tab-1:leaf-1' })
  })

  it('leaves it out for other agents, unknown conversations, servers and older hosts', () => {
    const offered = (tab: MobileSessionTab, hostCapabilities: string[], onPairedHost = true) =>
      resolveMobileTerminalClaudeAccountMove({
        tab,
        hostCapabilities,
        workspaceOnPairedHost: onPairedHost
      })
    expect(offered(claudeTab('codex'), capable)).toBeNull()
    expect(offered(claudeTab('claude', null), capable)).toBeNull()
    expect(offered(claudeTab(), capable, false)).toBeNull()
    expect(offered(claudeTab(), [])).toBeNull()
  })

  it('opens the picker from one action that closes the menu first', () => {
    const onOpen = vi.fn()
    const move = { paneKey: 'tab-1:leaf-1' }
    const actions = getMobileTerminalClaudeAccountMoveActions({ move, onOpen, t })
    expect(actions.map((action) => [action.id, action.closeBeforePress])).toEqual([
      ['claudeAccount', true]
    ])
    actions[0].onPress?.()
    expect(onOpen).toHaveBeenCalledWith(move)
    expect(getMobileTerminalClaudeAccountMoveActions({ move: null, onOpen, t })).toEqual([])
  })
})

describe('mobile Claude account choices', () => {
  it('lists System default and the host accounts, never WSL ones', () => {
    expect(mobileClaudeAccountChoices(claude, ['b'], t)).toEqual([
      {
        value: CLAUDE_SYSTEM_DEFAULT_CHOICE,
        label: 'System default',
        needsSignIn: false,
        otherOrganization: false
      },
      { value: 'a', label: 'a@example.com', needsSignIn: false, otherOrganization: false },
      { value: 'b', label: 'Work', needsSignIn: true, otherOrganization: true }
    ])
    expect(mobileClaudeAccountChoices(claude, [null], t)[0].otherOrganization).toBe(true)
  })

  it('checks the account the host says the conversation runs on', () => {
    expect(mobileClaudeAccountChoiceOf({ kind: 'account', accountId: 'a' })).toBe('a')
    expect(mobileClaudeAccountChoiceOf({ kind: 'system-default' })).toBe(
      CLAUDE_SYSTEM_DEFAULT_CHOICE
    )
    expect(mobileClaudeAccountChoiceOf({ kind: 'own-folder' })).toBeUndefined()
    expect(mobileClaudeAccountChoiceOf(null)).toBeUndefined()
  })

  it('asks the host where the terminal runs', async () => {
    const sendRequest = vi.fn(async (_method: string, _params?: unknown): Promise<RpcResponse> => ({
      id: '1',
      ok: true,
      result: { folder: { kind: 'account', accountId: 'a' }, otherOrganization: [null, 'b'] }
    }))
    expect(
      await readMobileClaudeSessionAccount({ sendRequest }, { paneKey: 'tab-1:leaf-1' })
    ).toEqual({ folder: { kind: 'account', accountId: 'a' }, otherOrganization: [null, 'b'] })
    expect(sendRequest.mock.calls.map((call) => call.slice(0, 2))).toEqual([
      ['accounts.claudeSessionAccount', { paneKey: 'tab-1:leaf-1' }]
    ])
  })
})

describe('moveMobileTerminalClaudeAccount', () => {
  it('sends System default as a null account and passes the stop consent only when given', async () => {
    const sendRequest = vi.fn(async (_method: string, _params?: unknown): Promise<RpcResponse> => ({
      id: '1',
      ok: true,
      result: { ok: true }
    }))
    const client: UnvalidatedRpcRequestPort = { sendRequest }
    const move = { paneKey: 'tab-1:leaf-1' }
    expect(
      await moveMobileTerminalClaudeAccount(client, move, CLAUDE_SYSTEM_DEFAULT_CHOICE, false)
    ).toEqual({ ok: true })
    await moveMobileTerminalClaudeAccount(client, move, 'b', true)
    expect(sendRequest.mock.calls.map((call) => call.slice(0, 2))).toEqual([
      ['accounts.moveClaudeSession', { paneKey: 'tab-1:leaf-1', accountId: null }],
      ['accounts.moveClaudeSession', { paneKey: 'tab-1:leaf-1', accountId: 'b', stopWork: true }]
    ])
  })

  it('reads a refusal', async () => {
    const client: UnvalidatedRpcRequestPort = {
      sendRequest: async () => ({ id: '1', ok: true, result: { ok: false, reason: 'working' } })
    }
    expect(
      await moveMobileTerminalClaudeAccount(client, { paneKey: 'tab-1:leaf-1' }, 'b', false)
    ).toEqual({ ok: false, reason: 'working' })
  })
})
