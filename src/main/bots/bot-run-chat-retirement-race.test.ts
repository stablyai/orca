import { expect, it, vi } from 'vitest'
import { BotSchema } from '../../shared/bot-types'
import { startBotRunChatCloser } from './bot-run-chat-close-runtime'
import { BotsDbWorkerClient } from './db-worker/bots-db-worker-client'
import { closeBotsDbStores, handleBotsDbRequest } from './db-worker/bots-db-worker-entry'
import { inProcessWorker } from '../worker-threads/in-process-worker.test-fixture'
import {
  B,
  authorityProfile,
  openAuthorityRuntime
} from '../runtime/agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { sessionAwaitsMail } from '../runtime/orchestration/db/bot-requests/bot-request-sender-pending'
import { runChatQueueAtRest } from './bot-run-chat-queued-hold'

it.each(['Run mail', 'an open item'])(
  'keeps a chat open when %s commits during retirement',
  async (work) => {
    const rig = await openAuthorityRuntime(
      await authorityProfile([], { records: [B], visible: [] })
    )
    const itemClient = new BotsDbWorkerClient(inProcessWorker(handleBotsDbRequest).factory)
    const realItems = itemClient.items.bind(itemClient)
    vi.spyOn(BotsDbWorkerClient.prototype, 'items').mockImplementation(realItems)
    await rig.store.setSessionTabVisibility(B, false, undefined, { background: true })
    const opened = await rig.host.history({ sessionId: B, direction: 'tail' })
    expect(opened).toMatchObject({ ok: true })
    expect(rig.store.isSessionInBackground(B)).toBe(true)
    const bot = BotSchema.parse({
      id: 'seeded-bot',
      name: 'Builder',
      hostId: 'local',
      folder: 'builder',
      folderWorkspaceId: rig.folderId,
      agent: 'codex',
      avatar: null,
      paused: false,
      runChatsCloseAfter: '24h',
      notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
      members: [],
      slack: null,
      createdAt: 1,
      updatedAt: 1
    })
    vi.spyOn(rig.runtime.bots, 'list').mockReturnValue([bot])
    const db = rig.runtime.getOrchestrationDb()
    const run = db.createRun({
      objective: 'Receive a worker report',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: testOrcaSessionId(B)
    })
    const items = rig.runtime.botItems.store(false)
    const closer = startBotRunChatCloser(rig.runtime, rig.profile)
    rig.runtime.botRunChatCloser = closer
    expect(await runChatQueueAtRest(rig.host, B)).toBeTypeOf('function')
    const close = rig.host.close.bind(rig.host)
    const attempted: unknown[] = []
    vi.spyOn(rig.host, 'close').mockImplementation((id, cause, admit) =>
      close(id, cause, (work) => {
        const accepted = admit?.(work) ?? true
        attempted.push({ work, accepted })
        return accepted
      }).catch((error: unknown) => {
        attempted.push(String(error))
        throw error
      })
    )
    const at = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(at)
    closer.arm(bot, B)
    const entered = Promise.withResolvers<void>()
    const pass = Promise.withResolvers<void>()
    const database = rig.host.deps.journalDatabase
    const effects = database.effects.bind(database)
    vi.spyOn(database, 'effects').mockImplementation(async (batch) => {
      if (
        batch.some((effect) => {
          if (effect.kind !== 'store' || effect.mutation.input.kind !== 'command') {
            return false
          }
          const { command } = effect.mutation.input
          return command.kind === 'tab-visibility' && command.sessionId === B && !command.visible
        })
      ) {
        entered.resolve()
        await pass.promise
      }
      return effects(batch)
    })
    clock.mockReturnValue(at + 25 * 60 * 60 * 1000)
    const sweep = closer.sweep()
    try {
      await Promise.race([
        entered.promise,
        sweep.then(() => {
          throw new Error(
            `the scheduled close did not submit a visibility write: ${JSON.stringify({ attempted, warnings: vi.mocked(console.warn).mock.calls.map((args) => args.map(String)), next: closer.nextSweepAt(), open: rig.store.isSessionInBackground(B) })}`
          )
        })
      ])
      if (work === 'Run mail') {
        db.insertMessage({
          from: 'worker',
          to: `run:${run.id}`,
          subject: 'Completed result',
          runId: run.id
        })
        expect(sessionAwaitsMail(db, [B])).toBe(true)
      } else {
        await items.add(
          {
            ownerBotId: bot.id,
            chatId: B,
            source: { kind: 'chat', title: null },
            title: 'An open follow-up',
            status: 'working',
            links: []
          },
          { kind: 'bot', botId: bot.id, chatId: B }
        )
        expect(await items.chatOwnsOpenItem(bot.id, B)).toBe(true)
      }
      expect(rig.store.isSessionInBackground(B)).toBe(true)
      pass.resolve()
      await sweep
      expect(rig.store.isSessionInBackground(B)).toBe(true)
      expect(closer.nextSweepAt()).toBeUndefined()
    } finally {
      pass.resolve()
      await sweep
      closer.clear()
      rig.runtime.botItems.dispose()
      itemClient.dispose()
      closeBotsDbStores()
    }
  }
)
