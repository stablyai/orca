import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ORCHESTRATION_AUTOMATION_KEEP_WORKERS_OPEN_RUNTIME_CAPABILITY } from '#shared/orchestration/orchestration-runtime-capabilities'
import { OrchestrationDb } from '../../db/orchestration-db'
import { startsInChatLineage } from '../../../rpc/methods/orchestration/worker/start/worker-chat-lineage'
import {
  forwardedAutomationKeepWorkersOpen,
  serverStartOptions,
  type forwardedChatLineage
} from './remote-owned-start'

type Runtime = Parameters<typeof forwardedChatLineage>[0]
type Caller = Parameters<typeof forwardedChatLineage>[3]
type Server = Parameters<typeof forwardedAutomationKeepWorkersOpen>[1]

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

  it('forwards dedicated automationKeepWorkersOpen to capable servers and falls back to keepOpen on older servers', async () => {
    const server: Server = {
      environmentId: 'env-1',
      name: 'Remote',
      peerFingerprint: 'peer-fp',
      homeFingerprint: 'home-fp',
      pairingRevision: 1
    }
    const capableRuntime = runtimeWith([
      ORCHESTRATION_AUTOMATION_KEEP_WORKERS_OPEN_RUNTIME_CAPABILITY
    ])
    const olderRuntime = runtimeWith([])

    await expect(
      forwardedAutomationKeepWorkersOpen(capableRuntime, server, undefined, true)
    ).resolves.toEqual({ automationKeepWorkersOpen: true })
    await expect(
      forwardedAutomationKeepWorkersOpen(capableRuntime, server, false, true)
    ).resolves.toEqual({ automationKeepWorkersOpen: true })
    await expect(
      forwardedAutomationKeepWorkersOpen(olderRuntime, server, undefined, true)
    ).resolves.toEqual({ keepOpen: true })
    await expect(
      forwardedAutomationKeepWorkersOpen(olderRuntime, server, false, true)
    ).resolves.toEqual({})
    await expect(
      forwardedAutomationKeepWorkersOpen(capableRuntime, server, true, false)
    ).resolves.toEqual({})

    expect(
      serverStartOptions({
        from: 'term_coord',
        spec: 'Task',
        automationKeepWorkersOpen: true
      })
    ).not.toHaveProperty('automationKeepWorkersOpen')
  })
})
