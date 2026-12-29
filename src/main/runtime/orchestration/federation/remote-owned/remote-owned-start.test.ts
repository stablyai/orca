import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ORCHESTRATION_WORKER_TOKEN_LIMIT_RUNTIME_CAPABILITY } from '#shared/orchestration/orchestration-runtime-capabilities'
import { serverTokenLimitError } from '../../../rpc/methods/orchestration/worker/start/admission/worker-token-limit-admission'
import type { OrchestrationEnvironmentTransport } from '../environment-transport'
import type { FederationRuntime } from '../federation-runtime'
import { RuntimeOrchestrationFederation } from '../runtime-orchestration-federation'
import { OrchestrationDb } from '../../db/orchestration-db'
import { startsInChatLineage } from '../../../rpc/methods/orchestration/worker/start/worker-chat-lineage'
import { refuseUnsupportedTokenLimit, type forwardedChatLineage } from './remote-owned-start'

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

it('refuses a token limit an older server would silently drop', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the capability probe reads only these members.
  const server = { name: 'old', peerFingerprint: 'old' } as Parameters<
    typeof refuseUnsupportedTokenLimit
  >[1]
  const capabilities = ['orchestration.worker-token-limit.v1']
  const runtime = runtimeWith(capabilities)
  const start = (maxTokens?: number) => refuseUnsupportedTokenLimit(runtime, server, { maxTokens })
  await start(1000)
  // Downgraded since that start.
  capabilities.length = 0
  await expect(start(1000)).rejects.toThrow(/needs a newer Orca on 'old'/)
  await start()
})

it('sends a limited start only to the server process that reported support', async () => {
  const capabilities = ['orchestration.contract.v1', 'orchestration.worker-token-limit.v1']
  let runtimeId = 'new'
  const starts: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a call uses only the transport's `call`.
  const transport = {
    call: async (
      ...[, method, , , , , send]: Parameters<OrchestrationEnvironmentTransport['call']>
    ) => {
      const _meta = { runtimeId }
      if (method === 'status.get') {
        const result = { capabilities: [...capabilities] }
        // Downgraded and restarted right after it answered.
        capabilities.length = 1
        runtimeId = 'old'
        return { id: method, ok: true, result, _meta }
      }
      if (send?.expectedRuntimeId !== runtimeId) {
        const error = { code: 'runtime_environment_changed', message: 'Server restarted.' }
        return { id: method, ok: false, error, _meta }
      }
      starts.push(runtimeId)
      return { id: method, ok: true, result: {}, _meta }
    }
  } as OrchestrationEnvironmentTransport
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a worker-server call reads nothing of the runtime.
  const federation = new RuntimeOrchestrationFederation({} as FederationRuntime, transport)
  const refusal = serverTokenLimitError('server')
  const requires = { capability: ORCHESTRATION_WORKER_TOKEN_LIMIT_RUNTIME_CAPABILITY, refusal }
  await expect(
    federation.callWorkerServer('server', 'orchestration.workerStart', {}, 1000, undefined, {
      requires
    })
  ).rejects.toBe(refusal)
  expect(starts).toEqual([])
})
