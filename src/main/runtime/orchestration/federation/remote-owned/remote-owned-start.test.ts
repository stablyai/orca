import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION,
  ORCHESTRATION_REPLAY_ONLY_RETRY_RUNTIME_CAPABILITY
} from '#shared/orchestration/orchestration-runtime-capabilities'
import { RuntimeOrchestrationFederation } from '../runtime-orchestration-federation'
import { OrchestrationDb } from '../../db/orchestration-db'
import { startsInChatLineage } from '../../../rpc/methods/orchestration/worker/start/worker-chat-lineage'
import type { forwardedChatLineage } from './remote-owned-start'

type Runtime = Parameters<typeof forwardedChatLineage>[0]
type Caller = Parameters<typeof forwardedChatLineage>[3]

/** Reads the agent-home list and answers the server's status probe; nothing else of the runtime. */
function runtimeWith(serverCapabilities: string[]): Runtime {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lineage read and the capability probe use only these members.
  return {
    parts: {
      bots: { records: { list: () => [{ folderWorkspaceId: 'home-1' }] } },
      orchestration: {
        callOrchestrationWorkerServer: async () => ({
          runtimeId: 'server-runtime',
          capabilities: serverCapabilities
        })
      }
    }
  } as unknown as Runtime
}

function session(workspaceId: string): Caller {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: membership reads only the session's workspace.
  return { sessionId: 'session-1', workspaceId } as unknown as Caller
}

describe('a chat-lineage start on a paired server', () => {
  let db: OrchestrationDb
  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
  })
  afterEach(() => db.close())

  it('is honoured on the server only from the paired Orca coordinating the Run', () => {
    const runtime = runtimeWith([])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the caller kind is read for a paired claim.
    const peer = { kind: 'peer' } as Caller
    const claim = { chatLineage: true } as const
    expect(startsInChatLineage(runtime, db, claim, peer)).toBe(true)
    expect(startsInChatLineage(runtime, db, claim, session('folder:elsewhere'))).toBe(false)
    expect(startsInChatLineage(runtime, db, {}, peer)).toBe(false)
  })
})

it('does not relaunch a worker if the paired runtime restarts without receipt recovery', async () => {
  let incarnation = 0
  const federation = new RuntimeOrchestrationFederation(runtimeWith([]), {
    resolve: () => ({
      environmentId: 'env_peer',
      name: 'Peer',
      peerFingerprint: 'peer',
      homePeerFingerprint: 'home',
      pairingRevision: 1
    }),
    async call(_id, method, _params, _timeout, envelope, _revision, send) {
      if (method === 'status.get') {
        incarnation++
        const capabilities: string[] = [ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY]
        if (incarnation === 1) {
          capabilities.push(ORCHESTRATION_REPLAY_ONLY_RETRY_RUNTIME_CAPABILITY)
        }
        return {
          id: 'probe',
          ok: true,
          result: { capabilities },
          _meta: { runtimeId: `rt_${incarnation}` }
        }
      }
      expect(envelope?.orchestrationContractVersion).toBe(
        ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION
      )
      expect(send?.expectedRuntimeId).toBe('rt_1')
      return {
        id: 'start',
        ok: false,
        error: { code: 'runtime_environment_changed', message: 'restarted' },
        _meta: { runtimeId: 'rt_2' }
      }
    }
  })
  try {
    await expect(
      federation.callWorkerServer('env_peer', 'orchestration.workerStart', {}, 1000, {
        orchestrationRequestId: 'req_start',
        orchestrationContractVersion: ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION
      })
    ).rejects.toMatchObject({ code: 'orchestration_migration_required' })
  } finally {
    federation.stopRelay()
  }
})
