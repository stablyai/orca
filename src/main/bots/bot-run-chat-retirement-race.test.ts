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
  root,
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
import { withTestAgentSessionDatabase } from '../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
import { createQueuedRigProvider } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { BOT_CHATS_REOPEN_METHOD } from '../runtime/rpc/methods/bots-chats-reopen'
import { runChatClosePublicationClaimed } from '../runtime/agent-session/agent-session-publication-fence'
import { requireRunChatMailAdmission } from '../runtime/rpc/methods/orchestration/messaging/run-chat-mail-admission'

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
    const closer = startBotRunChatCloser(rig.runtime, rig.profile, () => true)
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
  ).toEqual({ committed: false, refusal: 'unconfirmed', error })
  expect(captureStructuredSessionSurface(rig.host, B, rig.runtime)).toEqual(captured)
  expect(savedIds(rig)).toContain(B)
  expect(rig.store.isSessionTabVisible(B)).toBe(true)
})

it.each(['commit', 'rollback'] as const)(
  'keeps accepted Run mail in the inbox before visibility adoption after %s',
  async (outcome) => {
    const rig = await openAuthorityRuntime(
      await authorityProfile([], { records: [B], visible: [] }),
      undefined,
      false,
      true
    )
    const provider = createQueuedRigProvider(rig.store, { restartable: true }, () => rig.host)
    rig.acquire.mockImplementation(provider.adapter.acquire)
    vi.spyOn(rig.host.deps.adapter, 'open').mockImplementation(provider.adapter.open)
    vi.spyOn(rig.host.deps.adapter, 'dispatch').mockImplementation(provider.adapter.dispatch)
    vi.spyOn(rig.host.deps.adapter, 'disposeSession').mockImplementation(provider.closeSession)
    await rig.store.setSessionTabVisibility(B, false, undefined, { background: true })
    expect(await rig.host.history({ sessionId: B, direction: 'tail' })).toMatchObject({ ok: true })
    await rig.host.close(B, 'evict')
    expect(rig.host.hasSession(B)).toBe(false)
    await vi.waitFor(async () =>
      expect(await runChatQueueAtRest(rig.host, B)).toBeTypeOf('function')
    )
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
      objective: 'Receive the original result',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: testOrcaSessionId(B)
    })
    const mailbox = `run:${run.id}`
    if (outcome === 'rollback') {
      await withTestAgentSessionDatabase(root, (journalDb) =>
        journalDb.exec(`
        CREATE TRIGGER fail_visibility BEFORE DELETE ON agent_session_store_meta
        WHEN OLD.key = 'background_sessions'
        BEGIN SELECT RAISE(ABORT, 'fixture visibility rollback'); END;
      `)
      )
    }
    const closer = startBotRunChatCloser(rig.runtime, rig.profile, () => true)
    rig.runtime.botRunChatCloser = closer
    const start = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start)
    closer.arm(bot, B)
    const writerAnswered = Promise.withResolvers<void>()
    const adopt = Promise.withResolvers<void>()
    const journal = rig.host.deps.journalDatabase
    const effects = journal.effects.bind(journal)
    vi.spyOn(journal, 'effects').mockImplementation(async (batch) => {
      if (
        !batch.some(
          (effect) =>
            effect.kind === 'store' &&
            effect.mutation.input.kind === 'command' &&
            effect.mutation.input.command.kind === 'tab-visibility' &&
            !effect.mutation.input.command.visible
        )
      ) {
        return effects(batch)
      }
      try {
        return await effects(batch)
      } finally {
        writerAnswered.resolve()
        await adopt.promise
      }
    })
    clock.mockReturnValue(start + 25 * 60 * 60 * 1000)
    const sweep = closer.sweep()
    try {
      await Promise.race([
        writerAnswered.promise,
        sweep.then(() => {
          throw new Error('hide never reached the journal')
        })
      ])
      expect(runChatClosePublicationClaimed(B)).toBe(true)
      expect(rig.store.isSessionInBackground(B)).toBe(true)
      expect(() => requireRunChatMailAdmission(db, mailbox)).toThrow(
        expect.objectContaining({ code: 'run_chat_close_pending' })
      )
      const result = db.insertMessage({
        from: 'worker',
        to: mailbox,
        runId: run.id,
        subject: 'Connected result',
        body: 'The worker result stays on its original Run.'
      })
      rig.runtime.notifyMessageArrived(mailbox, 'status')
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(db.getMessageById(result.id)?.delivered_at).toBeNull()
      expect(provider.dispatch).not.toHaveBeenCalled()
      adopt.resolve()
      await sweep
      if (outcome === 'commit') {
        expect(rig.store.isSessionTabRetired(B)).toBe(true)
        expect(db.getMessageById(result.id)?.delivered_at).toBeNull()
        expect(
          await BOT_CHATS_REOPEN_METHOD.handler(
            { chatId: B },
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: implicit local reopen uses only the runtime.
            { runtime: rig.runtime } as never
          )
        ).toEqual({ reopened: true, chatId: B })
      } else {
        expect(rig.store.isSessionInBackground(B)).toBe(true)
        expect(runChatClosePublicationClaimed(B)).toBe(false)
      }
      await vi.waitFor(() => expect(provider.dispatch).toHaveBeenCalledTimes(1), { timeout: 7000 })
      const input = provider.dispatch.mock.calls[0]![0]
      expect(input.sessionId).toBe(B)
      expect(input.body.from).toMatchObject({
        orchestration: { mailbox, messages: [{ messageId: result.id }] }
      })
      expect(JSON.stringify(input.body.blocks)).toContain(
        'The worker result stays on its original Run.'
      )
      rig.runtime.notifyMessageArrived(mailbox, 'status')
      await rig.host.flushStreamedEvents(B)
      expect(provider.dispatch).toHaveBeenCalledTimes(1)
    } finally {
      adopt.resolve()
      await sweep
      closer.clear()
    }
  }
)
