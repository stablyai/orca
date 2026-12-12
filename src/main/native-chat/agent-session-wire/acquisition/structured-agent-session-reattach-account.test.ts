import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { acquireOwner } from './structured-agent-session-acquisition'
import type { AttachFlowInput } from './structured-agent-session-attach-flow'
import { launchedUnderOtherAccount } from '../recovery/structured-agent-session-outgrown-child'
import { openStructuredAgentSessionProviderChild } from '../startup/structured-agent-session-provider-open'

const HOME_A: AgentSessionAccountHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/profiles/a/home' }
const HOME_B: AgentSessionAccountHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/profiles/b/home' }

function reservedRecord(
  launchedAccount?: AgentSessionRecord['launchedAccount']
): AgentSessionRecord {
  return {
    schemaVersion: 2,
    sessionId: 'session-reattach',
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'ws-1',
      workspaceKind: 'git-worktree'
    },
    provider: 'claude',
    providerHandleChain: [],
    accountHome: HOME_A,
    ...(launchedAccount ? { launchedAccount } : {}),
    lease: {
      sessionId: 'session-reattach',
      runtimeKind: 'native',
      runtimeFence: 4,
      handoffStage: 'new-owner-proving',
      provenHandleLinkId: null,
      ownerProcess: null,
      reservedSpawnToken: 'spawn-4',
      leaseDeadlineAt: 20_000,
      lastRenewedAt: 1_000,
      handoffOperationId: null,
      claimKeyId: 'claim-1',
      claimStatus: 'reserved',
      unreconciled: false,
      deathEvidence: null
    },
    createdAt: 1_000,
    updatedAt: 1_000
  }
}

function attachInput(
  record: AgentSessionRecord,
  acquired: {
    accountHome?: AgentSessionAccountHome
    accountKey?: string
    reattached?: true
  },
  provedLaunchedAccount: AgentSessionRecord['launchedAccount']
): AttachFlowInput {
  const process = {
    hostId: 'host-1',
    pid: 901,
    processStartTimeMs: 1_001,
    spawnToken: 'spawn-4'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only fields read by acquireOwner.
  return {
    store: {
      commitProcessIdentity: vi.fn(async () => ({
        ...record,
        lease: { ...record.lease, ownerProcess: process }
      })),
      proveOwner: vi.fn(async () => {
        const { launchedAccount: _prev, ...rest } = record
        return {
          ...rest,
          ...(provedLaunchedAccount ? { launchedAccount: provedLaunchedAccount } : {}),
          lease: { ...record.lease, ownerProcess: process, claimStatus: 'live' as const }
        }
      })
    },
    adapter: {
      acquire: vi.fn(async () => ({
        process,
        acquisitionGeneration: 'gen-4',
        ...acquired
      }))
    },
    callerKey: 'caller-1',
    params: {
      envelope: { sessionId: record.sessionId },
      location: record.location,
      agent: record.provider
    },
    now: () => 2_000
  } as unknown as AttachFlowInput
}

describe('reattached chat live account reporting', () => {
  it('returns the proved launch account on reattach instead of the newly selected account, and drives outgrown-child retirement accurately', async () => {
    const kept = { fence: 4, accountHome: HOME_A, accountId: 'a' }
    const record = reservedRecord({ fence: 2, accountHome: HOME_A, accountId: 'a' })
    const result = await acquireOwner(
      attachInput(record, { accountHome: HOME_B, accountKey: 'key-b', reattached: true }, kept),
      record
    )
    expect(result.accountHome).toEqual(HOME_A)
    expect(result.accountKey).toBeUndefined()

    const liveChild = {
      generation: result.acquisitionGeneration,
      fence: 4,
      phase: 'ready' as const,
      accountHome: result.accountHome,
      accountKey: result.accountKey
    }
    // Selected account is B while the reattached child runs on A -> outgrown (retires to B).
    await expect(launchedUnderOtherAccount(liveChild, async () => HOME_B, undefined)).resolves.toBe(
      true
    )
    // Switching back to A matches the reattached child -> kept alive.
    await expect(launchedUnderOtherAccount(liveChild, async () => HOME_A, undefined)).resolves.toBe(
      false
    )
  })

  it('omits accountHome on reattach when no prior launch account proved', async () => {
    const record = reservedRecord(undefined)
    const result = await acquireOwner(
      attachInput(record, { accountHome: HOME_B, reattached: true }, undefined),
      record
    )
    expect(result.accountHome).toBeUndefined()
    expect(result.accountKey).toBeUndefined()
  })

  it('keeps acquired accountHome and accountKey on a fresh non-reattached launch', async () => {
    const record = reservedRecord(undefined)
    const result = await acquireOwner(
      attachInput(
        record,
        { accountHome: HOME_B, accountKey: 'key-b' },
        { fence: 4, accountHome: HOME_B }
      ),
      record
    )
    expect(result.accountHome).toEqual(HOME_B)
    expect(result.accountKey).toBe('key-b')
  })

  it('passes the matching live child accountHome into adapter.open and omits it when no matching child is indexed', async () => {
    const open = vi.fn(async (_input: Record<string, unknown>) => ({ reportedOptions: {} }))
    const makeContext = (liveChild?: {
      generation: string
      fence: number
      accountHome?: AgentSessionAccountHome
    }) => {
      const sessions = new Map<string, { child?: typeof liveChild }>()
      if (liveChild) {
        sessions.set('session-reattach', { child: liveChild })
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal host context for openStructuredAgentSessionProviderChild.
      return {
        deps: {
          adapter: { open, retireStartup: vi.fn() },
          store: { getRecord: () => null },
          logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() }
        },
        sessions,
        serialize: async (_id: string, task: () => Promise<unknown>) => task(),
        now: () => 2_000,
        runtimeState: {
          startupAttempts: {
            own: () => true,
            disown: vi.fn(),
            ready: vi.fn(),
            failed: vi.fn(),
            released: vi.fn()
          },
          acquireAborts: {
            begin: () => ({ signal: new AbortController().signal, end: vi.fn() })
          }
        },
        wakeDelivery: vi.fn(async () => {}),
        failStartingChild: vi.fn(async () => {})
      } as unknown as Parameters<typeof openStructuredAgentSessionProviderChild>[0]
    }

    await openStructuredAgentSessionProviderChild(
      makeContext({ generation: 'gen-4', fence: 4, accountHome: HOME_A }),
      'session-reattach',
      { generation: 'gen-4', fence: 4 }
    )
    expect(open).toHaveBeenLastCalledWith(expect.objectContaining({ accountHome: HOME_A }))

    await openStructuredAgentSessionProviderChild(
      makeContext({ generation: 'other-gen', fence: 4, accountHome: HOME_B }),
      'session-reattach',
      { generation: 'gen-4', fence: 4 }
    )
    expect(open.mock.calls.at(-1)?.[0]).not.toHaveProperty('accountHome')
  })
})
