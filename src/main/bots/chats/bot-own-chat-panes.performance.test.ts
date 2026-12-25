// Guards #82877: readBotOwnWork queried readSessionPartyRows once per bot instead of batching across all bots,
// and AutomationPersistence.listAutomations() re-normalized and re-sorted all automations on every read.
import { describe, expect, it, vi } from 'vitest'
import { formatOrcaSessionAddress } from '../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { structuredWorkerProcessIncarnation } from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-incarnation'
import { chatPaneKey } from '../../../shared/agent-session/view/structured-agent-session-projection'
import { agentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { Automation } from '../../../shared/automations/automation-definition'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { countIo, expectIoAtScale } from '../../../shared/testing/operation-count.test-support'
import type { AgentSessionRecordReader } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { makeTestBot } from '../bot.test-fixture'
import type { BotChatTreeHost } from '../chat-tree/bot-chat-tree-host'
import { createBotChatTreeIndex } from '../chat-tree/bot-chat-tree-index'
import { readBotChatInputs } from '../chat-tree/bot-chat-tree-base'
import { AutomationListCache } from '../../persistence/loading-store/automation-state/automation-list-cache'
import { AutomationPersistence } from '../../persistence/loading-store/automation-state/automation-persistence'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import { readBotOwnWork } from './bot-own-chat-panes'

function makeUuid(index: number, kind: 'a' | 'b' | 'c'): string {
  const hex = index.toString(16).padStart(12, '0')
  return `${kind.repeat(8)}-${kind.repeat(4)}-4${kind.repeat(3)}-8${kind.repeat(3)}-${hex}`
}

function makeConversation(sessionId: ReturnType<typeof testOrcaSessionId>, workspaceId: string) {
  const base = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId }))
  return agentSessionConversationView({
    ...base,
    location: { ...base.location, workspaceId }
  })
}

describe('bots.chats.own batching & automation list caching contract (#82877)', () => {
  it('reads session parties in one batched query regardless of bot count and keeps exact side-chat parity', async () => {
    const io = countIo()
    try {
      await expectIoAtScale(
        (size) => {
          const db = new OrchestrationDb(':memory:')
          const bots = Array.from({ length: size }, (_, i) =>
            makeTestBot({ id: `bot-${i}`, folderWorkspaceId: `home-${i}` })
          )
          const records = new Map<string, ReturnType<typeof makeConversation>>()
          const workerSessions: ReturnType<typeof testOrcaSessionId>[] = []
          const ownSessions: ReturnType<typeof testOrcaSessionId>[] = []
          for (let i = 0; i < size; i += 1) {
            const home = folderWorkspaceKey(bots[i].folderWorkspaceId)
            const ownId = testOrcaSessionId(makeUuid(i + 1, 'a'))
            const workerId = testOrcaSessionId(makeUuid(i + 1, 'b'))
            ownSessions.push(ownId)
            workerSessions.push(workerId)
            records.set(ownId, makeConversation(ownId, home))
            records.set(workerId, makeConversation(workerId, home))
            const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: `Worker ${i}` })
            db.dispatches.createDispatchContext({
              taskId: task.id,
              creator: { kind: 'system' },
              assigneeHandle: formatOrcaSessionAddress(workerId),
              processIncarnation: structuredWorkerProcessIncarnation(workerId),
              maxDepth: 10
            })
          }
          const lineageRevision = {}
          const store: AgentSessionRecordReader = {
            getRecord: (id) => records.get(id) ?? null,
            listRecords: () => [...records.values()],
            conversationCount: () => records.size,
            lineageRevision: () => lineageRevision,
            latestClearedFrom: () => null,
            onRecordsChanged: () => () => {}
          }
          let index: ReturnType<typeof createBotChatTreeIndex>
          const host: BotChatTreeHost = {
            bots: () => bots,
            externalConversations: () => [],
            chatTabs: async (workspaceId) => {
              const index = Number(workspaceId.slice('folder:home-'.length))
              return [{ sessionId: ownSessions[index], title: `Side ${index}` }]
            },
            statusRows: () => [],
            automations: () => [],
            automationRuns: () => new Map(),
            recordedWorkers: async () => [],
            sessionRecords: async () => store,
            db: () => db,
            dispatchWorkers: async () => [],
            backgroundRuns: { botOfLook: () => null, botOfTidyUp: () => null },
            index: { base: (bot, inputs) => index.base(bot, inputs) }
          }
          index = createBotChatTreeIndex({
            bots: () => bots,
            records: () => store,
            db: () => db,
            backgroundRuns: { botOfLook: () => null, botOfTidyUp: () => null },
            inputs: (bot) => readBotChatInputs(host, bot),
            changed: () => {}
          })
          // Warm the chat-tree index before measuring readBotOwnWork so the scale count measures
          // readBotOwnWork's own party reads rather than first-build base initialization.
          for (const bot of bots) {
            index.base(bot, readBotChatInputs(host, bot))
          }
          io.spy('sql', db.sessionParties, 'readSessionPartyRows')
          return { db, bots, host, ownSessions, index }
        },
        async ({ bots, host, ownSessions }, size) => {
          const work = await readBotOwnWork(host)
          expect(Object.keys(work.chats)).toHaveLength(size)
          for (let i = 0; i < size; i += 1) {
            expect(work.chats[bots[i].id]).toEqual([
              { paneKey: chatPaneKey(ownSessions[i]), title: `Side ${i}` }
            ])
          }
        },
        {
          n: 2,
          ceiling: { fs: 0, rpc: 0, sql: 1 },
          io,
          cleanup: ({ db, index }) => {
            index.dispose()
            db.close()
          }
        }
      )
    } finally {
      io.restore()
    }
  })

  it('reuses sorted listAutomations output until state.automations or cache invalidation changes', () => {
    const cache = new AutomationListCache()
    const makeAutomation = (id: string, name: string) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies fields read by listAutomations normalization and sort.
      ({
        id,
        name,
        prompt: 'p',
        agentId: 'codex',
        projectId: 'proj',
        workspaceMode: 'existing',
        workspaceId: null,
        baseBranch: null,
        reuseSession: false,
        timezone: 'UTC',
        rrule: 'FREQ=DAILY',
        dtstart: '2026-01-01T00:00:00Z',
        enabled: true,
        nextRunAt: null,
        createdAt: 1,
        updatedAt: 1
      }) as unknown as Automation
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: listAutomations reads only state.automations.
    const state = {
      automations: [makeAutomation('a-2', 'Zeta'), makeAutomation('a-1', 'Alpha')]
    } as unknown as PersistedState
    const persistence = new AutomationPersistence(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: listAutomations accesses only state and automationList.
      {
        state,
        automationList: cache,
        storageAuthority: 'desktop'
      } as unknown as ConstructorParameters<typeof AutomationPersistence>[0],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: not called by listAutomations().
      {} as ConstructorParameters<typeof AutomationPersistence>[1],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: not called by listAutomations().
      {} as ConstructorParameters<typeof AutomationPersistence>[2]
    )

    const sortSpy = vi.spyOn(String.prototype, 'localeCompare')
    try {
      const first = persistence.listAutomations()
      expect(first.map((entry) => entry.name)).toEqual(['Alpha', 'Zeta'])
      const initialCompares = sortSpy.mock.calls.length
      expect(initialCompares).toBeGreaterThan(0)

      sortSpy.mockClear()
      for (let i = 0; i < 10; i += 1) {
        expect(persistence.listAutomations().map((entry) => entry.name)).toEqual(['Alpha', 'Zeta'])
      }
      expect(sortSpy).toHaveBeenCalledTimes(0)

      state.automations = [...(state.automations ?? []), makeAutomation('a-3', 'Beta')]
      expect(persistence.listAutomations().map((entry) => entry.name)).toEqual([
        'Alpha',
        'Beta',
        'Zeta'
      ])
    } finally {
      sortSpy.mockRestore()
    }
  })
})
