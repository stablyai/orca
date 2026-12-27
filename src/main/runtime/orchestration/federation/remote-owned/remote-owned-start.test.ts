import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import { startsInChatLineage } from '../../../rpc/methods/orchestration/worker/start/worker-chat-lineage'
import { refuseUnsupportedTokenLimit, type forwardedChatLineage } from './remote-owned-start'

type Runtime = Parameters<typeof forwardedChatLineage>[0]
type Caller = Parameters<typeof forwardedChatLineage>[3]

/** Reads the agent-home list and answers the server's status probe; nothing else of the runtime. */
function runtimeWith(serverCapabilities: string[]): Runtime {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lineage read and the capability probe use only these members.
  return {
    bots: { list: () => [{ folderWorkspaceId: 'home-1' }] },
    callOrchestrationWorkerServer: async () => ({
      runtimeId: 'server-runtime',
      capabilities: serverCapabilities
    })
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
