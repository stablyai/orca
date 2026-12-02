import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { agentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  AGENT_SESSION_RECORD_SCHEMA_VERSION,
  type AgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { isAgentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { createPiRpcLaunchResolver } from '../../../runtime/agent-session/launch/structured-agent-launch-composition.test-support'
import { PI_RPC_AGENT } from '../../rpc-agent-definition'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function createRelocationFixture(options: {
  sessionId?: string
  headerId?: string
  forkedFrom?: AgentSessionRecord['forkedFrom']
}) {
  const root = await mkdtemp(join(tmpdir(), 'orca-pi-launch-relocate-'))
  tempDirs.push(root)
  const oldWorktree = join(root, 'worktree-old')
  const newWorktree = join(root, 'worktree-new')
  const sessionsDir = join(root, 'sessions')
  const dataDir = join(root, 'data')
  await Promise.all([
    mkdir(oldWorktree, { recursive: true }),
    mkdir(newWorktree, { recursive: true }),
    mkdir(sessionsDir, { recursive: true }),
    mkdir(dataDir, { recursive: true })
  ])
  const sessionUuid = options.sessionId ?? '11111111-1111-4111-8111-111111111111'
  const headerId = options.headerId ?? sessionUuid
  const transcriptPath = join(sessionsDir, `2026-12-02T10-00-00-000Z_${sessionUuid}.jsonl`)
  const header = {
    type: 'session',
    version: 3,
    id: headerId,
    timestamp: '2026-12-02T10:00:00.000Z',
    cwd: oldWorktree
  }
  await writeFile(transcriptPath, `${JSON.stringify(header)}\n`, 'utf8')

  const record: AgentSessionRecord = {
    schemaVersion: AGENT_SESSION_RECORD_SCHEMA_VERSION,
    sessionId: 'orca-pi-child',
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'ws-relocated',
      workspaceKind: 'git-worktree'
    },
    provider: 'pi',
    providerHandleChain: [
      {
        linkId: 'pi-1-adopted',
        handle: { transport: 'jsonl-rpc', agent: 'pi', nativeId: transcriptPath },
        origin: 'adopted',
        mintedAtFence: 1,
        observedAt: 1_700_000_000
      }
    ],
    accountHome: agentSessionAccountHome(PI_RPC_AGENT, join(root, 'pi-home')),
    lease: {
      sessionId: 'orca-pi-child',
      runtimeKind: 'native',
      runtimeFence: 1,
      handoffStage: null,
      provenHandleLinkId: null,
      ownerProcess: null,
      reservedSpawnToken: null,
      leaseDeadlineAt: 0,
      lastRenewedAt: 0,
      handoffOperationId: null,
      claimKeyId: 'claim-1',
      claimStatus: 'released',
      unreconciled: false,
      deathEvidence: null
    },
    ...(options.forkedFrom ? { forkedFrom: options.forkedFrom } : {}),
    createdAt: 1_700_000_000,
    updatedAt: 1_700_000_000
  }

  const resolveLaunch = createPiRpcLaunchResolver({
    store: {
      getRecord: (id) => (id === record.sessionId ? record : null),
      pinLaunchDirectory: async () => record
    },
    resolveWorkspacePath: async () => newWorktree,
    resolveEnvironment: async () => ({ PATH: '/usr/bin', HOME: root }),
    resolveCommand: () => '/usr/bin/pi',
    probeVersion: async () => ({ status: 'ready', version: '1.5.1' }),
    ensureBackgroundWorkBridge: async () => null,
    managedExtensionsEnabled: () => false,
    dataDirectory: dataDir
  })

  return {
    transcriptPath,
    newWorktree,
    resolveLaunch: () =>
      resolveLaunch({
        sessionId: record.sessionId,
        workspaceId: record.location.workspaceId,
        hostId: record.location.executionHostId,
        agent: 'pi',
        providerHandle: record.providerHandleChain[0]!.handle
      })
  }
}

describe('Pi RPC launch directory relocation for adopted forks', () => {
  it('recovers an Orca-forked Pi chat via --fork when its worktree moved before resume', async () => {
    const forkedFrom = {
      sessionId: 'orca-pi-parent',
      itemId: 'legacy:pi:orca-pi-parent:m1',
      childBoundary: { kind: 'item' as const, itemId: 'legacy:pi:orca-pi-parent:m1' }
    }
    const { transcriptPath, newWorktree, resolveLaunch } = await createRelocationFixture({
      forkedFrom
    })

    const launch = await resolveLaunch()
    expect(launch.cwd).toBe(newWorktree)
    expect(launch.sessionFile).toBeUndefined()
    expect(launch.forkFile).toBe(transcriptPath)
    expect(launch.lineage).toEqual([transcriptPath])
    expect(launch.inheritedBoundary).toEqual(forkedFrom.childBoundary)
  })

  it('still refuses a plain adopted Pi session with transcriptNotFound when the directory differs', async () => {
    const { resolveLaunch } = await createRelocationFixture({})

    const error = await resolveLaunch().catch((caught: unknown) => caught)
    expect(isAgentSessionRefusalError(error)).toBe(true)
    if (isAgentSessionRefusalError(error)) {
      expect(error.refusal.code).toBe('agent_session_identity_required')
      expect(error.refusal.details?.reason).toBe('transcriptNotFound')
    }
  })

  it('still enforces the adopted handle id check on Orca-forked Pi sessions', async () => {
    const { resolveLaunch } = await createRelocationFixture({
      headerId: '99999999-9999-4999-8999-999999999999',
      forkedFrom: {
        sessionId: 'orca-pi-parent',
        itemId: 'legacy:pi:orca-pi-parent:m1',
        childBoundary: { kind: 'start' }
      }
    })

    const error = await resolveLaunch().catch((caught: unknown) => caught)
    expect(isAgentSessionRefusalError(error)).toBe(true)
    if (isAgentSessionRefusalError(error)) {
      expect(error.refusal.code).toBe('agent_session_identity_required')
      expect(error.refusal.details?.reason).toBe('transcriptNotFound')
    }
  })
})
