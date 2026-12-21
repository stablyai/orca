// Guards PR #72422: settling the chats a workspace removal closes runs inside the chat store's queue, so
// its database work must not grow with the chats, bots, other Runs or /clear chain, and its record reads
// only by one per chat.
import { afterEach, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import {
  countIo,
  expectIoAtScale
} from '../../../../../shared/testing/operation-count.test-support'
import { agentSessionRecordFixture } from '../../../../native-chat/testing/agent-session-record-test-fixture'
import SyncDatabase from '../../../../sqlite/sync-database'
import { retireStructuredSessionTabsForWorktree } from '../../../workspaces/removal/structured-session-worktree-teardown'
import { createRun, openHideRig, type HideRig } from './ended-chat-hide.test-fixture'

afterEach(() => vi.restoreAllMocks())

const location = { workspaceId: 'repo::/a' }
const chat = (kind: number, n: number) =>
  testOrcaSessionId(
    `7b0c4c55-1f7e-4c55-9d43-${kind.toString(16)}${n.toString(16).padStart(11, '0')}`
  )

it('closing a workspace costs one work lookup however many chats, bots, Runs and /clear steps it has', async () => {
  const io = countIo()
  let reads = 0
  let botLists = 0
  try {
    await expectIoAtScale(
      async (size) => {
        // The live chat ends a /clear chain of `size` steps and coordinates one Run; `size` idle chats
        // hold nothing, `size` Runs belong to other chats and `size` bots live elsewhere.
        const chain = Array.from({ length: size + 1 }, (_, n) => chat(1, n))
        const idle = Array.from({ length: size }, (_, n) => chat(2, n))
        const live = chain[size]
        const records = [
          ...chain.map((sessionId, n) =>
            agentSessionRecordFixture({
              sessionId,
              location,
              ...(n < size
                ? {
                    conversationCommand: {
                      command: 'clear',
                      phase: 'committed',
                      state: 'completed',
                      replacementSessionId: chain[n + 1],
                      operationId: `clear-${n}`,
                      callerKey: 'test'
                    }
                  }
                : {})
            })
          ),
          ...idle.map((sessionId) => agentSessionRecordFixture({ sessionId, location }))
        ]
        const bots = Array.from({ length: size }, (_, n) => ({ folderWorkspaceId: `bot-${n}` }))
        const rig = await openHideRig({
          records,
          sessionTabs: [live, ...idle].map((sessionId) => ({
            tabId: `tab-${sessionId}`,
            sessionId
          })),
          bots: () => (botLists++, bots)
        })
        const run = createRun(rig.db, chain[0]).id
        idle.forEach((_, n) => createRun(rig.db, chat(3, n)))
        return { rig, run, chats: [...chain, ...idle] }
      },
      async ({ rig, run, chats }, size) => {
        const read = rig.store.getConversation
        vi.spyOn(rig.store, 'getConversation').mockImplementation((id) => (reads++, read(id)))
        reads = 0
        botLists = 0
        await retireStructuredSessionTabsForWorktree(
          chats.map((sessionId) => ({ sessionId, agent: 'claude' as const }))
        )
        expect(rig.db.getRun(run)?.coordinator_orca_session_id).toBeNull()
        expect({ reads, botLists }).toEqual({ reads: 2 * size + 3, botLists: 1 })
      },
      {
        n: 3,
        ceiling: { fs: 0, rpc: 0, sql: 14 },
        io: spyOrchestrationSql(io),
        cleanup: ({ rig }: { rig: HideRig }) => rig.close()
      }
    )
  } finally {
    io.restore()
  }
})

function spyOrchestrationSql(io: ReturnType<typeof countIo>) {
  io.spy('sql', SyncDatabase.prototype, 'prepare', 'exec')
  return io
}
