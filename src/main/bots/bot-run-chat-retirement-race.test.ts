import { expect, it, vi } from 'vitest'
import { BotSchema } from '../../shared/bot-types'
import { startBotRunChatCloser } from './bot-run-chat-close-runtime'
import { BotsDbWorkerClient } from './db-worker/bots-db-worker-client'
import { closeBotsDbStores, handleBotsDbRequest } from './db-worker/bots-db-worker-entry'
import { inProcessWorker } from '../worker-threads/in-process-worker.test-fixture'
import {
  B,
  authorityProfile,
  openAuthorityRuntime,
  savedIds
} from '../runtime/agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { sessionAwaitsMail } from '../runtime/orchestration/db/bot-requests/bot-request-sender-pending'
import { runChatQueueAtRest } from './bot-run-chat-queued-hold'
import { botItemMailId, sendBotItemMail } from '../runtime/rpc/methods/bots-items-mail'
import {
  captureStructuredSessionSurface,
  retireCapturedStructuredSessionSurface
} from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import { chatTabCommandsSettled } from '../runtime/terminal/layout/session-layout-apply.test-fixture'

it.each(['Run mail', 'an open item', 'mail owed by a closed item'])(
  'keeps a chat open with %s',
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
    await rig.host.close(B, 'evict')
    expect(rig.host.hasSession(B)).toBe(false)
    expect(rig.store.getConversation(B)?.ownerObservation).toMatchObject({
      claimStatus: 'released',
      unreconciled: false
    })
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
    if (work === 'mail owed by a closed item') {
      const { uid } = await items.add(
        {
          ownerBotId: bot.id,
          chatId: B,
          source: { kind: 'chat', title: null },
          title: 'A completed follow-up',
          status: 'working',
          links: []
        },
        { kind: 'bot', botId: bot.id, chatId: B }
      )
      await items.ownerStatus({ uids: [uid], to: 'done' }, { kind: 'owner' })
      expect(await items.chatOwnsOpenItem(bot.id, B)).toBe(false)
      expect((await items.owedMail(0)).mails).toMatchObject([
        { ownerBotId: bot.id, chatId: B, changes: [{ item: { uid, status: 'done' } }] }
      ])
      expect(sessionAwaitsMail(db, [B])).toBe(false)
    }
    const closer = startBotRunChatCloser(rig.runtime, rig.profile)
    rig.runtime.botRunChatCloser = closer
    expect(await runChatQueueAtRest(rig.host, B)).toBeTypeOf('function')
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
      if (work === 'mail owed by a closed item') {
        pass.resolve()
        await sweep
        expect(rig.store.isSessionInBackground(B)).toBe(true)
        expect(closer.nextSweepAt()).toBeUndefined()

        vi.spyOn(rig.runtime, 'notifyMessageArrived').mockImplementation(() => {})
        vi.spyOn(rig.runtime.botSessions, 'sendItemMail').mockImplementation(async (mail) => {
          const transferred = await sendBotItemMail(rig.runtime, mail)
          const id = botItemMailId(mail.id)
          expect(db.getMessageById(id)?.to_handle).toBe(`orca_session_id:${B}`)
          db.markAsRead([id], { kind: 'orca' })
          return transferred
        })
        await rig.runtime.botItems.sendOwedMail()
        await closer.sweep()
        expect((await items.owedMail(0)).mails).toEqual([])
        expect(closer.nextSweepAt()).toBe(at + 49 * 60 * 60 * 1000)
        expect(rig.store.isSessionInBackground(B)).toBe(true)
        return
      }
      await Promise.race([
        entered.promise,
        sweep.then(() => {
          throw new Error('the scheduled close did not submit a visibility write')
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

it('keeps the raw and saved tab when automatic retirement cannot commit', async () => {
  const rig = await openAuthorityRuntime(await authorityProfile([B], { visible: [B] }))
  await rig.runtime.publishStructuredAgentSessionTab({
    workspaceId: rig.workspace,
    sessionId: B,
    agent: 'claude',
    activate: false
  })
  await chatTabCommandsSettled()
  const captured = captureStructuredSessionSurface(rig.host, B, rig.runtime)
  expect(captured?.presentation?.raw?.tabId).toEqual(expect.any(String))
  expect(savedIds(rig)).toContain(B)

  const error = new Error('visibility write refused')
  vi.spyOn(rig.host.deps.journalDatabase, 'effects').mockRejectedValueOnce(error)
  expect(
    await retireCapturedStructuredSessionSurface(
      rig.host,
      B,
      captured,
      rig.runtime,
      false,
      () => true
    )
  ).toEqual({ committed: false, error })
  expect(captureStructuredSessionSurface(rig.host, B, rig.runtime)).toEqual(captured)
  expect(savedIds(rig)).toContain(B)
  expect(rig.store.isSessionTabVisible(B)).toBe(true)
})
