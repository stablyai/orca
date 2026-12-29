import { assertLocalWorktree } from './start/launch/worker-claude-account'
import { EVERY_AGENT_CHAT } from '#shared/native-chat/every-agent-chat.test-fixture'
import { describe, expect, it, vi } from 'vitest'
import type { ClaudeManagedAccountSummary } from '#shared/agent-accounts/managed-account-types'
import { WorkerStartParams } from '#shared/rpc-contract/orchestration/orchestration-worker-start-params'
import {
  createWorkerLaunchReceipt,
  withWorkerLaunchAccount
} from './start/launch/worker-launch-preferences'
import { prepareLocalWorkerStart } from './start/launch/worker-start-validation'
import { decideWorkerStartMode } from '../structured-workers/orchestration-worker-start-mode'
import { decideAgentLaunchMode } from '../../../../../agent-launch/agent-launch-mode'
import { parseStartOptions } from './follow-up/worker-earlier-work'
import { reopenWorkerTerminal } from './follow-up/worker-follow-up-placement'
import type { WorkerResumeSession } from '../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'

function account(id: string, email: string): ClaudeManagedAccountSummary {
  return {
    id,
    email,
    managedAuthRuntime: 'host',
    wslDistro: null,
    authMethod: 'subscription-oauth',
    organizationUuid: null,
    organizationName: null,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }
}

function createRuntime() {
  return {
    parts: {
      workers: { validateOrchestrationAgentLauncher: vi.fn() },
      host: {
        accounts: {
          getClaudeAccountsSnapshot: () => ({
            accounts: [
              account('acct-a', 'active@example.com'),
              account('acct-b', 'pinned@example.com')
            ],
            activeAccountId: 'acct-a'
          })
        }
      }
    }
  }
}

function prepare(params: Record<string, unknown>) {
  return prepareLocalWorkerStart({
    params: WorkerStartParams.parse({ task: 'task_1', from: 'term_coord', ...params }),
    createsWorktree: false,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: prepareLocalWorkerStart reads only the account roster the fake runtime provides.
    runtime: createRuntime() as never
  })
}

describe('worker-start --account', () => {
  it('rejects --account beside --terminal at the schema', () => {
    const parsed = WorkerStartParams.safeParse({
      task: 'task_1',
      from: 'term_coord',
      terminal: 'term_worker',
      account: 'acct-b'
    })
    expect(parsed.success).toBe(false)
    expect(parsed.error?.issues.map((issue) => issue.message)).toContain(
      '--account applies to a new Claude terminal and cannot combine with --terminal.'
    )
  })

  it('resolves an email to the pinned account and records it in the launch receipt', async () => {
    const { claudeAccount, launch } = await prepare({
      agent: 'claude',
      account: 'PINNED@example.com'
    })

    expect(claudeAccount).toEqual({
      accountId: 'acct-b',
      email: 'pinned@example.com',
      isActiveOnHost: false
    })
    const expected = { id: 'acct-b', email: 'pinned@example.com', mode: 'pinned' }
    expect(launch.receipt.requested.account).toEqual(expected)
    expect(launch.receipt.effective?.account).toEqual(expected)
  })

  it('reports the active host account as an unpinned launch', async () => {
    expect(
      (await prepare({ agent: 'claude', account: 'acct-a' })).launch.receipt.requested.account?.mode
    ).toBe('active')
  })

  it('restarts a fresh follow-up on the account the worker started with', async () => {
    const { launch } = await prepare({ agent: 'claude', account: 'pinned@example.com' })
    const startOptions = JSON.stringify({ agent: 'claude', launch: launch.receipt })
    expect(parseStartOptions(startOptions)).toMatchObject({ agent: 'claude', account: 'acct-b' })
    const unpinned = (await prepare({ agent: 'claude' })).launch.receipt
    expect(
      parseStartOptions(JSON.stringify({ agent: 'claude', launch: unpinned })).account
    ).toBeUndefined()
  })

  it('reopens a pinned worker conversation on its own account', async () => {
    const resumeAgentSessionInWorkspace = vi.fn(
      async (_worktreeId: string, _request: Record<string, unknown>) => ({
        ok: true as const,
        handle: 'h',
        paneKey: 'tab:leaf',
        ptyId: 'pty-1'
      })
    )
    const session: WorkerResumeSession = {
      agent: 'claude',
      providerSession: { key: 'session_id', id: 's-1' },
      captureHostId: 'local'
    }
    const runtime = { resumeAgentSessionInWorkspace }
    await reopenWorkerTerminal(runtime, 'wt-1', session, 'disp-1', 'acct-b')
    await reopenWorkerTerminal(runtime, 'wt-1', session, 'disp-2')
    expect(resumeAgentSessionInWorkspace.mock.calls.map(([, request]) => request)).toEqual([
      expect.objectContaining({ mutationId: 'disp-1', claudeAccountId: 'acct-b' }),
      expect.not.objectContaining({ claudeAccountId: expect.anything() })
    ])
  })

  it('rejects non-Claude agents and unknown accounts before any dispatch exists', async () => {
    await expect(prepare({ agent: 'codex', account: 'acct-b' })).rejects.toThrow(
      '--account applies only to --agent claude.'
    )
    await expect(prepare({ agent: 'claude', account: 'nobody@example.com' })).rejects.toThrow(
      /orca account list/
    )
  })

  it('leaves receipts without --account exactly as before', async () => {
    const receipt = createWorkerLaunchReceipt({ agent: 'claude' })
    expect(withWorkerLaunchAccount(receipt, undefined)).toBe(receipt)
    const prepared = await prepare({ agent: 'claude' })
    expect(prepared.launch.receipt).toEqual(receipt)
    expect(prepared.claudeAccount).toBeUndefined()
  })

  it('downgrades a structured default to a terminal worker', () => {
    const settings = {
      nativeChatProviders: EVERY_AGENT_CHAT
    }
    expect(decideWorkerStartMode({ params: { agent: 'claude' }, settings }).mode).toBe('structured')
    const mode = decideWorkerStartMode({ params: { agent: 'claude', account: 'acct-b' }, settings })
    expect(mode).toMatchObject({
      mode: 'terminal',
      preferred: 'structured',
      reason: 'pinned_claude_account'
    })
    expect(mode.detail).toContain('--account')
  })

  it('refuses an explicit chat request instead of starting it on another account', () => {
    expect(() =>
      decideAgentLaunchMode({
        placement: { agent: 'claude', claudeAccount: 'acct-b' },
        settings: null,
        surface: 'chat'
      })
    ).toThrow(/can't open as a chat/)
  })

  it('refuses an SSH workspace placement', async () => {
    await expect(
      assertLocalWorktree(
        { showTerminalWorkspaceLaunchScope: vi.fn(async () => ({ connectionId: 'ssh-1' })) },
        'wt-1'
      )
    ).rejects.toThrow(/SSH workspace/)
    await expect(
      assertLocalWorktree(
        { showTerminalWorkspaceLaunchScope: vi.fn(async () => ({ connectionId: null })) },
        'wt-1'
      )
    ).resolves.toBeUndefined()
  })
})
