import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { AgentSessionRefusalError } from '../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../../../agent-session/records/agent-session-record-store-test-harness'
import type { RpcContext } from '../../core'
import { launchAgentOnHost } from './agent-launch'

it('durably replays a pre-effect budget refusal after policy changes and reopening the store', async () => {
  const now = Date.parse('2026-12-09T12:00:00.000Z')
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  const directory = await mkdtemp(join(tmpdir(), 'launch-budget-replay-'))
  try {
    let store = await openTestAgentSessionRecordStore(directory)
    const configured = await store.botBudgets.apply({
      action: 'policy',
      policy: {
        botId: 'bot',
        enabled: true,
        limitMicrousd: 1_000_000,
        timezone: 'UTC',
        expectedRevision: 0
      }
    })
    const workspace = folderWorkspaceKey('home')
    const bots = [{ id: 'bot', folderWorkspaceId: 'home' }]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: all runtime reads before the real budget refusal are supplied; no launch surface is created.
    const context = {
      caller: { kind: 'desktop' },
      runtime: {
        bots: { list: () => bots },
        requireStore: () => ({ getSettings: () => ({}), getBots: () => bots }),
        parts: {
          catalog: {
            showTerminalWorkspaceLaunchScope: async () => ({
              id: workspace,
              path: '/home',
              connectionId: null
            })
          },
          tabs: { callerTabLists: { holderOf: async () => 'headless' } }
        },
        openedAgentSessionRecordStore: () => store,
        openAgentSessionRecordStore: async () => store,
        getExistingOrchestrationDbForReceipts: () => undefined
      }
    } as unknown as RpcContext
    const operationId = `${now}-0123456789abcdef0123456789abcdef`
    const params = {
      operationId,
      agent: 'codex' as const,
      surface: 'terminal' as const,
      target: { kind: 'existing' as const, worktree: workspace }
    }
    const expected = {
      refusal: {
        code: 'agent_session_operation_invalid',
        details: { reason: 'botBudgetAccountingUnavailable' }
      }
    }
    await expect(launchAgentOnHost(params, context)).rejects.toMatchObject(expected)
    expect(store.getOperationRow('trusted-local:desktop', operationId)?.outcome).toMatchObject({
      status: 'failed',
      code: 'agent_session_operation_invalid',
      details: { reason: 'botBudgetAccountingUnavailable' }
    })
    await store.botBudgets.apply({
      action: 'policy',
      policy: {
        botId: 'bot',
        enabled: false,
        limitMicrousd: 1_000_000,
        timezone: 'UTC',
        expectedRevision: configured.policy!.revision
      }
    })
    await closeTestAgentSessionDatabase(directory)
    store = await openTestAgentSessionRecordStore(directory)
    await expect(launchAgentOnHost(params, context)).rejects.toBeInstanceOf(
      AgentSessionRefusalError
    )
    await expect(launchAgentOnHost(params, context)).rejects.toMatchObject(expected)
  } finally {
    vi.useRealTimers()
    await closeTestAgentSessionDatabase(directory)
    await rm(directory, { recursive: true, force: true })
  }
})
