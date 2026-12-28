import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import { startsInChatLineage } from '../../../rpc/methods/orchestration/worker/start/worker-chat-lineage'

type Runtime = Parameters<typeof startsInChatLineage>[0]
type Caller = Parameters<typeof startsInChatLineage>[3]

function runtimeWithBotHome(): Runtime {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this test only reads the bot home list and conversation seam.
  return {
    bots: { list: () => [{ folderWorkspaceId: 'home-1' }] },
    getExternalConversationSeam: () => undefined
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
    const runtime = runtimeWithBotHome()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the caller kind is read for a paired claim.
    const peer = { kind: 'peer' } as Caller
    const claim = { chatLineage: true } as const
    expect(startsInChatLineage(runtime, db, claim, peer)).toBe(true)
    expect(startsInChatLineage(runtime, db, claim, session('folder:elsewhere'))).toBe(false)
    expect(startsInChatLineage(runtime, db, {}, peer)).toBe(false)
  })
})
