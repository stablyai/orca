import { expect, it } from 'vitest'
import type { AgentSessionJournal } from '../../native-chat/agent-session-journal/journal-store'
import { deliverPendingPullRequestEvents } from './pr-event-delivery'
import type { PRWatchRead, PRWatchReadValues, PRWatchStorage } from './pr-watch-storage'

function outbox(initial?: PRWatchReadValues['oldest-delivery']) {
  let pending: PRWatchReadValues['oldest-delivery'] = initial ?? {
    eventId: 1,
    prKey: 'github.com/example/project#12',
    headSha: 'a'.repeat(40),
    occurrence: 1,
    verdict: 'success',
    completedAt: 1_000
  }
  const database: PRWatchStorage = {
    readOnly: false,
    isClosed: false,
    async read<O extends PRWatchRead>(operation: O): Promise<PRWatchReadValues[O['kind']]> {
      if (operation.kind !== 'oldest-delivery') {
        throw new Error(`Unexpected read: ${operation.kind}`)
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only oldest-delivery reaches this fixture.
      return pending as PRWatchReadValues[O['kind']]
    },
    async write(operation) {
      throw new Error(`Unexpected write outside the journal append: ${operation.kind}`)
    }
  }
  return {
    database,
    deliver: () => {
      pending = null
    }
  }
}

function openJournal(
  complete: () => void | Promise<void>,
  newestTurn: () => Promise<unknown> = async () => null
) {
  const deliveredFences: number[] = []
  const journal = {
    reads: {
      newestTurn,
      pendingSubmissions: async () => [],
      hasRecordedItem: async () => false
    },
    async appendItem(...[, , options, prepare]: Parameters<AgentSessionJournal['appendItem']>) {
      const staged = await prepare?.stage?.({ savedAt: 1_000, row: 'item' })
      const effect = staged?.effects?.[0]
      if (effect?.kind !== 'pr-watch' || effect.operation.kind !== 'delivered') {
        throw new Error('CI delivery must be marked in the journal append')
      }
      await complete()
      deliveredFences.push(options.fence)
      return true
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the drain uses only these journal reads and the truthiness of appendItem.
  return { journal: journal as unknown as AgentSessionJournal, deliveredFences }
}

it('delivers pending CI through the reopened journal after the previous journal closes', async () => {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<{ state: string }>()
  const abort = new AbortController()
  const { database, deliver } = outbox()
  const old = openJournal(deliver, () => {
    entered.resolve()
    return release.promise
  })
  const reopened = openJournal(deliver)
  const closing = deliverPendingPullRequestEvents({
    database,
    sessionId: 'chat',
    fence: 1,
    journal: old.journal,
    signal: abort.signal
  })
  await entered.promise
  const opening = deliverPendingPullRequestEvents({
    database,
    sessionId: 'chat',
    fence: 2,
    journal: reopened.journal
  })
  abort.abort()
  release.resolve({ state: 'running' })
  await Promise.all([closing, opening])

  expect(old.deliveredFences).toEqual([])
  expect(reopened.deliveredFences).toEqual([2])
})

it('lets chat opening finish while a bot notice is still waiting to append', async () => {
  const { database, deliver } = outbox({
    verdict: 'review-post',
    eventId: 1,
    prKey: 'github.com/example/project#12',
    postId: 'bot-comment',
    completedAt: 1_000,
    text: 'New comment by review-bot'
  })
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const current = openJournal(async () => {
    entered.resolve()
    await release.promise
    deliver()
  })
  const opening = deliverPendingPullRequestEvents({
    database,
    sessionId: 'chat',
    fence: 1,
    journal: current.journal,
    openLogger: { warn: () => {} }
  })
  await entered.promise
  let returned = false
  void opening.then(() => {
    returned = true
  })
  try {
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(returned).toBe(true)
    expect(current.deliveredFences).toEqual([])
  } finally {
    release.resolve()
    await opening
  }
})
