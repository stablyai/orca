import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { codexProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { createTrackedJournalOpener } from '../../native-chat/agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { withTestAgentSessionDatabase } from '../../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
import { openTestAgentSessionDatabase } from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { insertPRCheckEvent } from './pr-check-event-tables'
import { deliverPendingPullRequestEvents } from './pr-event-delivery'
import type { PRWatchStorage } from './pr-watch-storage'
import { prWatchStorage } from './pr-watch-storage-client'
import { insertPRChatAction } from './pr-watch-tables'

const CHAT = 'chat'
const HEAD = 'a'.repeat(40)
const NOW = 1_800_000_000_000

const journals = createTrackedJournalOpener()
const roots: string[] = []
afterEach(async () => {
  await journals.closeAll()
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

async function chatOwedOneLine() {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'orca-pr-event-delivery-'))
  roots.push(stateDirectory)
  const openAtFence = (fence: number) =>
    journals.open({
      identity: {
        sessionId: CHAT,
        workspaceId: 'workspace-1',
        hostId: 'local',
        agent: 'codex',
        providerHandle: codexProviderHandle('thread-1')
      },
      stateDirectory,
      recover: { fence },
      now: () => NOW
    })
  const journal = await openAtFence(1)
  await withTestAgentSessionDatabase(stateDirectory, (db) => {
    insertPRChatAction(db, {
      chatId: CHAT,
      anchor: { itemId: 'push', revision: 1 },
      forgeHost: 'github.com',
      owner: 'example',
      repo: 'project',
      number: 12,
      kind: 'pushed',
      headSha: HEAD,
      observedAt: NOW
    })
    insertPRCheckEvent(db, {
      prKey: 'github.com/example/project#12',
      headSha: HEAD,
      verdict: 'success',
      observedAt: NOW,
      isCurrentHead: true
    })
  })
  const database = prWatchStorage(await openTestAgentSessionDatabase(stateDirectory))
  return { database, journal, openAtFence }
}

function pauseFirstRead(database: PRWatchStorage) {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let first = true
  const paused: PRWatchStorage = {
    readOnly: database.readOnly,
    get isClosed() {
      return database.isClosed
    },
    async read(operation) {
      const value = await database.read(operation)
      if (first) {
        first = false
        entered.resolve()
        await release.promise
      }
      return value
    },
    write: (operation) => database.write(operation)
  }
  return { paused, entered: entered.promise, release: release.resolve }
}

it('appends an owed CI line once through the reopened journal when the closed one was mid-drain', async () => {
  const { database, journal: closed, openAtFence } = await chatOwedOneLine()
  expect(await database.read({ kind: 'has-delivery', chatId: CHAT })).toBe(true)
  const { paused, entered, release } = pauseFirstRead(database)

  const first = deliverPendingPullRequestEvents({
    database: paused,
    journal: closed,
    sessionId: CHAT,
    fence: 1
  })
  await entered
  await closed.close()
  const reopened = await openAtFence(2)
  const second = deliverPendingPullRequestEvents({
    database: paused,
    journal: reopened,
    sessionId: CHAT,
    fence: 2
  })
  release()
  await Promise.all([first, second])

  const { result } = await reopened.history({ direction: 'tail' })
  expect(result.ok && result.page.items.map(({ body }) => body)).toEqual([
    expect.objectContaining({ kind: 'status', tone: 'success', ciResultAt: NOW })
  ])
  expect(await database.read({ kind: 'has-delivery', chatId: CHAT })).toBe(false)
})
