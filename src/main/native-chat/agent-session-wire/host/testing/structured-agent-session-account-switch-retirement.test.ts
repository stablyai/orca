import { afterEach, expect, it } from 'vitest'
import { createAgentModelCatalogService } from '../../../agent-model-catalog/agent-model-catalog-service'
import { AgentModelCatalogStore } from '../../../agent-model-catalog/agent-model-catalog-store'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { releaseIdleChatsOnOtherAccount } from '../structured-agent-session-account-switch'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

async function idleSavedAccountChat() {
  await rig?.dispose()
  let selected = 'account-a'
  const current = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    accountKey: () => selected
  })
  rig = current
  await current.settleAccepted(await current.workingSend(), 'one')
  await eventually(() => {
    const { conversationDelivery, sessions } = current.host.collaboratorsForTests()
    expect(conversationDelivery.loop.isRunning(SESSION)).toBe(false)
    expect(sessions.get(SESSION)?.activityRead).toBeUndefined()
  })
  return {
    rig: current,
    child: () => current.host.collaboratorsForTests().sessions.get(SESSION)?.child,
    select: (key: string) => {
      selected = key
    },
    moveChats: () => releaseIdleChatsOnOtherAccount(current.host, 'claude', () => true),
    sendAfterStop: async (text = 'and then?') => {
      const fence = current.store.getConversation(SESSION)!.currentFence
      const { id, result } = current.send(text, undefined, { fence })
      expect(await result).toMatchObject({ ok: true })
      await eventually(async () =>
        expect((await current.submission(id))?.handedOverAt).toBeDefined()
      )
    }
  }
}

it('does not lose a turn-completion edge that lands while the initial switch check reads work', async () => {
  const chat = await idleSavedAccountChat()
  const running = chat.child()!
  const journal = chat.rig.host.collaboratorsForTests().sessions.get(SESSION)!.journal
  chat.rig
    .providerEvents()
    .appendItem(
      { provider: 'claude', sessionId: THREAD, uuid: 'racing-turn' },
      { kind: 'turn', turnId: 'racing-turn', state: 'running' },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await chat.rig.host.flushStreamedEvents(SESSION)

  // Complete the turn during the initial switch's currentWorkOnce read so that read sees the move and defers.
  let racedOnce = false
  const readWork = journal.reads.work
  journal.reads.work = async (request) => {
    const answer = await readWork(request)
    if (request.operation.kind === 'child-work' && !racedOnce) {
      racedOnce = true
      await journal.appendItem(
        { provider: 'claude', sessionId: THREAD, uuid: 'racing-turn' },
        {
          kind: 'turn',
          turnId: 'racing-turn',
          state: 'completed',
          outcome: 'success',
          completedAt: NOW + 3
        },
        { fence: running.fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    }
    return answer
  }

  chat.select('account-b')
  await chat.moveChats()
  await eventually(() => expect(chat.child()).toBeNull())
})

it('reacquires the selected account after a switch interrupts a chat model listing', async () => {
  const store = new AgentModelCatalogStore()
  const started = Promise.withResolvers<void>()
  const late = Promise.withResolvers<void>()
  let selected = '/a'
  const account = async () => ({ variable: 'CODEX_HOME', path: selected })
  const modelCatalog = createAgentModelCatalogService({
    store,
    getConversation: (id) => rig?.store.getConversation(id) ?? undefined,
    getRecord: (id) => rig?.store.getRecord(id) ?? undefined,
    drivesRecord: () => true,
    resolveAccountHome: account,
    probes: {
      codex: async (home) => {
        const id = 'path' in home ? home.path : 'unexpected'
        if (id === '/a') {
          started.resolve()
          await late.promise
        }
        return {
          origin: 'probe',
          complete: true,
          models: [{ id, label: id, efforts: [], isDefault: true }]
        }
      }
    }
  })
  try {
    rig = await createQueuedMessageTestRig({
      hostDeps: { modelCatalog, launchAccountHome: account }
    })
    const request = { agent: 'codex', sessionId: SESSION, waitForListing: true }
    const first = rig.host.reads.readModelCatalog(request)
    await started.promise
    selected = '/b'
    store.expireScopes('codex')
    late.resolve()
    expect(await first).toEqual({ origin: 'unknown', listingInProgress: true })
    expect(store.hasEntryForAgent('codex')).toBe(false)
    expect(await rig.host.reads.readModelCatalog(request)).toMatchObject({
      origin: 'probe',
      models: [{ id: '/b' }]
    })
  } finally {
    late.resolve()
    await modelCatalog.stop()
  }
})
