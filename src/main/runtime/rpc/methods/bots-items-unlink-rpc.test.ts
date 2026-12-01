// `orca bot item unlink` end to end: the CLI's envelope, the host's caller check, the real stores.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { agentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { OrchestrationRequestEvidence } from '../../../../cli/orchestration/identity/orchestration-compatibility-envelope'
import {
  BotItemWorkerLinks,
  type BotItemWorkerLinksDeps
} from '../../../bots/bot-item-worker-links'
import { BotItemsStore } from '../../../bots/bot-items-store'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { RpcDispatcher } from '../dispatcher'
import { BOT_ITEMS_WRITE_METHODS } from './bots-items-write-methods'

const CHAT = '54889ba4-947c-4531-8221-8ab6aea262a9'
const BOT = {
  id: 'helper',
  name: 'Helper',
  folderWorkspaceId: 'home',
  chatSessionId: CHAT,
  notifications: { needsPermission: false }
}
const ACTOR = { kind: 'bot', botId: BOT.id, chatId: CHAT } as const

describe('bots.items.unlink over RPC', () => {
  let dir: string
  let items: BotItemsStore
  let db: OrchestrationDb

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'orca-item-unlink-'))
    items = BotItemsStore.open(':memory:')
    db = new OrchestrationDb(join(dir, 'orchestration.sqlite'))
    const record = agentSessionRecordFixture({
      sessionId: CHAT,
      location: { workspaceId: folderWorkspaceKey(BOT.folderWorkspaceId) }
    })
    const view = agentSessionConversationView(record)
    const store = {
      getRecord: () => record,
      requireWritableRecord: () => record,
      listRecords: () => [record],
      getConversation: (id: string) => (id === CHAT ? view : null),
      listConversations: () => [view],
      isSessionTabRetired: () => false
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the record store is read.
    setStructuredAgentSessionHost({ deps: { store } } as unknown as StructuredAgentSessionHost)
  })

  afterEach(async () => {
    setStructuredAgentSessionHost(null)
    items.dispose()
    db.close()
    await rm(dir, { recursive: true, force: true })
  })

  /** The store's methods this path calls, awaited as its worker answers. */
  const remote = () => ({
    byNumber: async (n: number) => items.byNumber(n),
    get: async (uid: string) => items.get(uid),
    links: async (uid: string) => items.links(uid),
    events: async (...args: Parameters<BotItemsStore['events']>) => items.events(...args),
    unlink: async (...args: Parameters<BotItemsStore['unlink']>) => items.unlink(...args),
    linkStartedWorker: async (...args: Parameters<BotItemsStore['linkStartedWorker']>) =>
      items.linkStartedWorker(...args)
  })

  async function unlink(item: number, refs: string[]) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the ports this call reads.
    const runtime = {
      getRuntimeId: () => 'test',
      getOrchestrationDb: () => db,
      ensureStructuredAgentSessionHost: async () => {},
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
      bots: { enabled: () => true, assertEnabled: () => {}, list: () => [BOT] },
      botItems: {
        store: remote,
        chatSource: () => ({ kind: 'home', title: null }),
        changed: () => {},
        views: async (records: object[]) => records.map((record) => ({ ...record, links: [] })),
        sendOwedMail: async () => {}
      }
    } as unknown as OrcaRuntimeService
    const dispatcher = new RpcDispatcher({ runtime, methods: BOT_ITEMS_WRITE_METHODS })
    const envelope = new OrchestrationRequestEvidence({ ORCA_AGENT_SESSION_ID: CHAT }).envelopeFor(
      'bots.items.unlink',
      { remote: false, mutation: true, requestId: undefined }
    )
    return dispatcher.dispatch({
      id: 'r1',
      authToken: 'token',
      method: 'bots.items.unlink',
      params: { item: String(item), refs },
      ...envelope
    })
  }

  function startWorker(origin: string | undefined, followUpOf?: string): string {
    const task = db.createTask({ runId: 'run_legacy_local', spec: 'work' })
    const { dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 100,
      taskId: task.id,
      startOptions: { agent: 'codex' },
      ...(origin ? { originRef: origin } : {}),
      ...(followUpOf ? { followUpOf } : {})
    })
    db.db.prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?").run(dispatch.id)
    return dispatch.id
  }

  /** What a Dispatch change does: Orca's own catch-up linking. */
  async function workerChanged(dispatchId: string): Promise<void> {
    let done = (): void => {}
    const settled = new Promise<void>((resolve) => (done = resolve))
    const tracked = { remote: remote(), linkedDispatches: async () => new Set<string>() }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the flush reads only these.
    const store = tracked as unknown as NonNullable<ReturnType<BotItemWorkerLinksDeps['store']>>
    new BotItemWorkerLinks({
      store: () => store,
      db: () => db,
      starter: () => null,
      starterBotId: () => BOT.id,
      linksOf: async () => [],
      sendOwedMail: async () => {},
      changed: async () => done(),
      warn: (error) => {
        throw error
      }
    }).dispatchChanged(dispatchId)
    await settled
  }

  it('lets a bot chat unlink, by any step of the chain, and later steps stay unlinked', async () => {
    const { uid } = items.add(
      {
        ownerBotId: BOT.id,
        chatId: CHAT,
        source: { kind: 'home', title: null },
        title: 'Ship it',
        status: 'working',
        links: []
      },
      ACTOR
    )
    const origin = `bot-item:${uid}`
    const first = startWorker(origin)
    items.linkStartedWorker(uid, first, ACTOR)
    const second = startWorker(undefined, first)

    const response = await unlink(items.get(uid)!.number, [`dispatch:${second}`])

    expect(response).toMatchObject({ ok: true })
    expect(items.links(uid)).toEqual([])
    expect(db.getDispatchContextById(first)?.origin_ref).toBeNull()
    expect(db.getDispatchContextById(second)?.origin_ref).toBeNull()
    const third = startWorker(undefined, second)
    await workerChanged(third)
    await workerChanged(first)
    expect(items.links(uid)).toEqual([])
  })
})
