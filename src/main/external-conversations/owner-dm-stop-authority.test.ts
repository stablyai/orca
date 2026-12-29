import { join } from 'node:path'
import type { AgentPaneChange } from '../agent-hooks/observations/agent-transition-detector'
import { describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { setSecretStore } from '#shared/secure-storage/secret-store'
import { FakeLarkServer } from '../lark/__tests__/fake-lark-server'
import { LarkCredentialStore } from '../lark/lark-credential-store'
import { LarkHostService } from '../lark/lark-host-service'
import { larkConversationExternalId } from '../lark/lark-message-text'
import { larkOwnerDmContainer } from '../lark/lark-owner-dm-key'
import { LarkStateStore } from '../lark/lark-state-store'
import { runtimeLarkOwnerDmChats } from '../runtime/integrations/lark-owner-dm-chats'
import '../runtime/orchestration/db/contract-constants'
import '../runtime/orchestration/db/dispatch-row-writer'
import '../runtime/orchestration/db/messages/mailbox-routing-page'
import { chatPaneKey } from './external-conversation-chat'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import { conversationReplyFill } from './external-conversation-reply-fill'
import { ExternalConversationSeam } from './external-conversation-seam'
import { createRealSeamHarness, HOME_CHAT_ID } from './local-dm-own-chats.test-fixture'
import { LocalTurnReplyQueue } from './local-turn-reply-queue'
import { makeScoutBot, ownerDmRegressionContext } from './owner-dm-regression.test-fixture'

const SEAL_PREFIX = Buffer.from('SYNTH_6526A_V1:')

function installSyntheticSecretStore(): void {
  setSecretStore({
    isEncryptionAvailable: () => true,
    describeProtectionGap: () => null,
    encryptString: (plaintext) => Buffer.concat([SEAL_PREFIX, Buffer.from(plaintext, 'utf-8')]),
    decryptString: (ciphertext) => {
      if (!ciphertext.subarray(0, SEAL_PREFIX.length).equals(SEAL_PREFIX)) {
        throw new Error('synthetic_seal_corrupted')
      }
      return ciphertext.subarray(SEAL_PREFIX.length).toString('utf-8')
    }
  })
}

describe('Lark Stop authority across asynchronous cancellation', () => {
  const { cleanups } = ownerDmRegressionContext()

  async function bootActiveOwnerTurn(
    tag: string,
    appId: string,
    ownerOpenId: string,
    legacyDefault = false
  ) {
    installSyntheticSecretStore()
    const bot = makeScoutBot()
    bot.chatSessionId = HOME_CHAT_ID
    bot.larkApps = [
      { appId, region: 'lark', ...(legacyDefault ? {} : { ownerOpenId }), botName: `Scout_${tag}` }
    ]
    let active: LarkHostService | null = null
    const h = createRealSeamHarness(bot, () => active?.repliesFilled())
    cleanups.push(() => h.close(), h.installChatHost())
    const selected = testOrcaSessionId(legacyDefault ? '00000001' : '00009101')
    const paneKey = chatPaneKey(selected)
    h.addOwnerChat(selected)

    const hookRows = new Map<string, AgentStatusIpcPayload>()
    const paneListeners = new Set<(change: AgentPaneChange) => void>()
    const publishHookRow = (pk: string, state: 'working' | 'done', stateStartedAt: number) => {
      hookRows.set(pk, {
        paneKey: pk,
        state,
        prompt: '',
        connectionId: null,
        receivedAt: stateStartedAt,
        stateStartedAt,
        structuredHost: 'owned'
      })
      paneListeners.forEach((fn) =>
        fn({ kind: 'observed', paneKey: pk, workspace: null, phase: state, at: stateStartedAt })
      )
    }
    const localTurnReplies = new LocalTurnReplyQueue({
      journal: () => h.replyJournal,
      onSaved: () => active?.repliesFilled()
    })
    const seam = new ExternalConversationSeam({
      store: h.store,
      receipts: new DeliveryReceipts(() =>
        h.ownerDmRuntime.parts.orchestration.getExistingOrchestrationDb()
      ),
      onWorkspaceRemoved: () => () => {},
      readHookRow: (pk) => hookRows.get(pk) ?? null,
      onAgentPaneChange: (fn) => {
        paneListeners.add(fn)
        return () => paneListeners.delete(fn)
      },
      replyFill: () =>
        conversationReplyFill(
          () => h.replyJournal,
          () => active?.repliesFilled()
        ),
      enqueueLocalTurnReply: (event) => localTurnReplies.enqueue(event)
    })
    cleanups.push(() => {
      localTurnReplies.dispose()
      seam.dispose('connectors_disabled')
    })

    const chat = h.host.chat!.current()!
    const origSubscribe = chat.subscribeTurnCompletions.bind(chat)
    type CompletionEmit = Parameters<typeof origSubscribe>[0]['emit']
    const emitters: CompletionEmit[] = []
    vi.spyOn(chat, 'subscribeTurnCompletions').mockImplementation((listener) => {
      emitters.push(listener.emit)
      return origSubscribe(listener)
    })

    const extraTurnItems: AgentJournalRenderItem[] = []
    const origJournalReads = chat.journalReads.bind(chat)
    vi.spyOn(chat, 'journalReads').mockImplementation(async (sessionId) => {
      const reads = await origJournalReads(sessionId)
      return {
        ...reads,
        operationWindow: async (...args) => {
          const res = await reads.operationWindow(...args)
          if (sessionId !== selected || extraTurnItems.length === 0) {
            return res
          }
          const items = [...res.snapshot.items, ...extraTurnItems]
          const maxSeq = Math.max(
            res.snapshot.cursor.sequence,
            ...extraTurnItems.map((item) => item.sequence)
          )
          return {
            ...res,
            snapshot: {
              ...res.snapshot,
              cursor: { epoch: 'e1', sequence: maxSeq },
              items
            }
          }
        }
      }
    })

    let isWorking = false
    let currentWorkHook: (() => Promise<void>) | undefined
    const currentWork = chat.currentWork.bind(chat)
    vi.spyOn(chat, 'currentWork').mockImplementation(async (...args) => {
      const work = await currentWork(...args)
      if (!work) {
        throw new Error('observed work unavailable')
      }
      await currentWorkHook?.()
      vi.spyOn(work, 'working').mockImplementation(() => isWorking)
      return work
    })

    const cancelCalls: { sessionId: string; ownerOpenIdAtCancel: string | null }[] = []
    let svcRef: LarkHostService | null = null
    const TURN1_STARTED_AT = h.getNow() + 1_000
    vi.spyOn(chat.mutations, 'cancel').mockImplementation(async (_caller, req) => {
      const credNow = svcRef ? await svcRef.credentialStore.getApp(appId) : null
      cancelCalls.push({
        sessionId: req.envelope.sessionId,
        ownerOpenIdAtCancel: credNow?.ownerOpenId ?? null
      })
      isWorking = false
      h.setBusy(selected, false)
      const endedAt = TURN1_STARTED_AT + 500
      const cancelTurnId = `prov-cancel-${cancelCalls.length}`
      const turnSeq = 90 + cancelCalls.length
      const opener = h.messages(selected).at(-1)
      extraTurnItems.push({
        itemId: `turn-item-cancel-${cancelCalls.length}`,
        revision: 1,
        sequence: turnSeq,
        observedAt: endedAt,
        body: {
          kind: 'turn',
          turnId: cancelTurnId,
          state: 'completed',
          outcome: 'cancellation',
          startedAt: TURN1_STARTED_AT,
          ...(opener ? { userItemId: opener.itemId } : {})
        }
      })
      publishHookRow(paneKey, 'done', endedAt)
      emitters.forEach((emit) =>
        emit({
          type: 'completion',
          completion: {
            sessionId: selected,
            turnId: cancelTurnId,
            scope: {
              executionHostId: LOCAL_EXECUTION_HOST_ID,
              wslDistro: null,
              workspaceId: folderWorkspaceKey('folder-scout'),
              workspaceKind: 'folder'
            },
            outcome: 'cancellation',
            completedAt: endedAt,
            journalCursor: { epoch: 'e1', sequence: turnSeq }
          }
        })
      )
      return {
        ok: true as const,
        replayed: false,
        fence: 1,
        cursor: { epoch: 'e1', sequence: turnSeq },
        value: { cancelled: true, turnId: cancelTurnId }
      }
    })

    const server = new FakeLarkServer()
    server.registerApp({
      appId,
      appSecret: `sec_6526a_${tag}`,
      botOpenId: `ou_bot_6526a_${tag}`,
      botName: `Scout_${tag}`
    })
    await server.start()
    cleanups.push(() => server.close())

    const credStore = new LarkCredentialStore(join(h.dir, 'apps.enc'))
    await credStore.saveApp({
      appId,
      appSecret: `sec_6526a_${tag}`,
      region: 'lark',
      botId: bot.id,
      ownerOpenId,
      botOpenId: `ou_bot_6526a_${tag}`,
      botName: `Scout_${tag}`
    })
    const stateStore = new LarkStateStore(join(h.dir, 'lark-state.json'))
    const svc = new LarkHostService({
      userDataPath: h.dir,
      getBots: () => [bot],
      seam: () => seam,
      host: () => h.host,
      ownerDmChats: runtimeLarkOwnerDmChats({
        ...h.ownerDmRuntime,
        parts: {
          ...h.ownerDmRuntime.parts,
          bots: { ...h.ownerDmRuntime.parts.bots, records: { list: () => [bot] } }
        }
      }),
      credentialStore: credStore,
      stateStore,
      replyJournal: () => h.replyJournal,
      isEnabled: () => true,
      domainOverride: server.baseUrl,
      now: h.getNow
    })
    active = svc
    svcRef = svc
    cleanups.push(async () => {
      svc.stop()
      await stateStore.flush().catch(() => undefined)
    })
    await svc.start()
    await server.waitForClient(appId)
    await expect.poll(() => svc.wsManager.getConnectionState(appId)).toBe('connected')
    if (!legacyDefault) {
      await svc.ownerDmSettings(bot.id, appId, { mode: 'session', sessionId: selected })
    }
    const liveCred = (await credStore.getApp(appId))!
    const chatId = `oc_owner_${tag}`
    const ownerExtId = larkConversationExternalId(
      appId,
      legacyDefault
        ? chatId
        : larkOwnerDmContainer({
            pairingId: liveCred.ownerDmBindingId!,
            installationId: liveCred.installationId!,
            ownerOpenId,
            chatId,
            sessionId: selected
          })
    )

    await server.pushEvent(appId, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: ownerOpenId }, sender_type: 'user' },
      message: {
        message_id: `om_${tag}_turn1`,
        chat_id: chatId,
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: `start turn 1 (${tag})` })
      }
    })
    await expect.poll(() => h.messages(selected).length).toBe(1)
    isWorking = true
    h.setBusy(selected, true)
    publishHookRow(paneKey, 'working', TURN1_STARTED_AT)

    await expect.poll(() => seam.replyTarget(paneKey)?.turnId ?? null).toBe(TURN1_STARTED_AT)
    const findStatusCardOps = () =>
      server.ops.filter(
        (op) => op.kind === 'send' && op.targetId === chatId && op.msgType === 'interactive'
      )
    await expect.poll(() => findStatusCardOps().length).toBe(1)

    const turn1Id = seam.replyTarget(paneKey)!.turnId!
    const statusCardOps = findStatusCardOps()
    expect(statusCardOps).toHaveLength(1)
    const statusCardOp = statusCardOps[0]!
    const statusCardMsgId = statusCardOp.messageId
    const parsedStatusCard: {
      schema?: string
      config?: { summary?: { content?: string } }
      body?: {
        elements?: {
          tag?: string
          columns?: {
            elements?: {
              tag?: string
              icon?: { token?: string }
              text?: { content?: string }
              behaviors?: { type?: string; value?: Record<string, unknown> }[]
            }[]
          }[]
        }[]
      }
    } = JSON.parse(statusCardOp.content ?? '{}')
    expect(parsedStatusCard.schema).toBe('2.0')
    expect(parsedStatusCard.config?.summary?.content).toBe('Working…')
    const stopButtons = (parsedStatusCard.body?.elements ?? [])
      .flatMap((el) => el.columns ?? [])
      .flatMap((col) => col.elements ?? [])
      .filter((el) => el.tag === 'button' && el.icon?.token === 'stop_outlined')
    expect(stopButtons).toHaveLength(1)
    const stopButton = stopButtons[0]!
    expect(stopButton.text?.content).toBe('Stop')
    const stopBehavior = stopButton.behaviors?.[0]
    expect(stopBehavior?.type).toBe('callback')
    const cardStopValue = stopBehavior?.value ?? {}
    expect(cardStopValue.action).toBe('stop')
    expect(cardStopValue.externalId).toBe(ownerExtId)
    if (cardStopValue.turnId !== undefined) {
      expect(Number(cardStopValue.turnId)).toBe(turn1Id)
    }

    const pushStop = (turnIdOverride?: number) =>
      server.pushEvent(appId, 'card.action.trigger', {
        operator: { open_id: ownerOpenId },
        context: { open_message_id: statusCardMsgId, open_chat_id: chatId },
        action: {
          tag: 'button',
          value: {
            ...cardStopValue,
            ...(turnIdOverride !== undefined ? { turnId: String(turnIdOverride) } : {})
          }
        }
      })

    return {
      bot,
      h,
      seam,
      selected,
      paneKey,
      server,
      credStore,
      svc,
      chatId,
      ownerExtId,
      turn1Id,
      statusCardMsgId,
      cancelCalls,
      pushStop,
      publishHookRow,
      setWorking: (v: boolean) => {
        isWorking = v
        h.setBusy(selected, v)
      },
      setCurrentWorkHook: (fn?: () => Promise<void>) => {
        currentWorkHook = fn
      }
    }
  }

  it.each(['unpair', 'rebind', 'other-owner', 'configured-owner'])(
    'refuses Stop after %s during queued delivery settling',
    async (mode) => {
      const APP_ID = 'cli_a1b2c3d4e5f60091'
      const OWNER = 'ou_owner_6526a_1'
      const s = await bootActiveOwnerTurn('a1', APP_ID, OWNER)

      const gateEntered = Promise.withResolvers<void>()
      const gateRelease = Promise.withResolvers<void>()
      s.h.setAdmissionGate(async () => {
        gateEntered.resolve()
        await gateRelease.promise
      })
      await s.server.pushEvent(APP_ID, 'im.message.receive_v1', {
        sender: { sender_id: { open_id: OWNER }, sender_type: 'user' },
        message: {
          message_id: 'om_a1_queued',
          chat_id: s.chatId,
          chat_type: 'p2p',
          message_type: 'text',
          content: JSON.stringify({ text: 'queued followup holding seam chain' })
        }
      })
      await gateEntered.promise

      const cancelEntered = Promise.withResolvers<void>()
      const origCancel = s.seam.cancel.bind(s.seam)
      vi.spyOn(s.seam, 'cancel').mockImplementation((...args) => {
        cancelEntered.resolve()
        return origCancel(...args)
      })

      const stopAckPromise = s.pushStop(s.turn1Id)
      await cancelEntered.promise
      await Promise.resolve()

      if (mode === 'configured-owner') {
        s.bot.larkApps = s.bot.larkApps!.map((app) => ({
          ...app,
          ownerOpenId: 'ou_configured_successor'
        }))
      } else if (mode === 'turn-replaced') {
        s.publishHookRow(s.paneKey, 'working', s.turn1Id + 5_000)
      } else {
        await s.svc.updateAppMetadata(APP_ID, { ownerOpenId: undefined })
        if (mode !== 'unpair') {
          await s.svc.updateAppMetadata(APP_ID, {
            ownerOpenId: mode === 'rebind' ? OWNER : 'ou_successor_owner'
          })
        }
      }
      const patchesBeforeRelease = s.server.ops.filter(
        (op) => op.kind === 'patch' && op.messageId === s.statusCardMsgId
      ).length
      gateRelease.resolve()
      const stopAck = await stopAckPromise

      const patchesAfterUnpair = s.server.ops
        .filter((op) => op.kind === 'patch' && op.messageId === s.statusCardMsgId)
        .slice(patchesBeforeRelease)

      expect(stopAck.ackData).toEqual({
        toast: { type: 'info', content: 'No active turn to stop.' }
      })
      expect(s.cancelCalls).toHaveLength(0)
      expect(patchesAfterUnpair).toHaveLength(0)
    }
  )

  it.each(['unpair', 'rebind', 'other-owner', 'turn-replaced', 'configured-owner'])(
    'refuses Stop after %s during native work observation',
    async (mode) => {
      const APP_ID = 'cli_a1b2c3d4e5f60092'
      const OWNER = 'ou_owner_6526a_2'
      const s = await bootActiveOwnerTurn('a2', APP_ID, OWNER)

      const workEntered = Promise.withResolvers<void>()
      const workRelease = Promise.withResolvers<void>()
      s.setCurrentWorkHook(async () => {
        workEntered.resolve()
        await workRelease.promise
      })

      const stopAckPromise = s.pushStop(s.turn1Id)
      await workEntered.promise
      if (mode === 'configured-owner') {
        s.bot.larkApps = s.bot.larkApps!.map((app) => ({
          ...app,
          ownerOpenId: 'ou_configured_successor'
        }))
      } else if (mode === 'turn-replaced') {
        s.publishHookRow(s.paneKey, 'working', s.turn1Id + 5_000)
      } else {
        await s.svc.updateAppMetadata(APP_ID, { ownerOpenId: undefined })
        if (mode !== 'unpair') {
          await s.svc.updateAppMetadata(APP_ID, {
            ownerOpenId: mode === 'rebind' ? OWNER : 'ou_successor_owner'
          })
        }
      }
      const patchesBeforeRelease = s.server.ops.filter(
        (op) => op.kind === 'patch' && op.messageId === s.statusCardMsgId
      ).length
      workRelease.resolve()
      const stopAck = await stopAckPromise

      const patchesAfterUnpair = s.server.ops
        .filter((op) => op.kind === 'patch' && op.messageId === s.statusCardMsgId)
        .slice(patchesBeforeRelease)

      expect(stopAck.ackData).toEqual({
        toast: { type: 'info', content: 'No active turn to stop.' }
      })
      expect(s.cancelCalls).toHaveLength(0)
      expect(patchesAfterUnpair).toHaveLength(0)
    }
  )

  it('A3 turn already replaced during settling wait -> turnIsCurrent fence refuses cancellation (0 cancelCalls, successor Turn 2 protected)', async () => {
    const APP_ID = 'cli_a1b2c3d4e5f60093'
    const OWNER = 'ou_owner_6526a_3'
    const s = await bootActiveOwnerTurn('a3', APP_ID, OWNER)

    const gateEntered = Promise.withResolvers<void>()
    const gateRelease = Promise.withResolvers<void>()
    s.h.setAdmissionGate(async () => {
      gateEntered.resolve()
      await gateRelease.promise
    })
    await s.server.pushEvent(APP_ID, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: OWNER }, sender_type: 'user' },
      message: {
        message_id: 'om_a3_queued',
        chat_id: s.chatId,
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'queued followup holding seam chain' })
      }
    })
    await gateEntered.promise

    const cancelEntered = Promise.withResolvers<void>()
    const origCancel = s.seam.cancel.bind(s.seam)
    vi.spyOn(s.seam, 'cancel').mockImplementation((...args) => {
      cancelEntered.resolve()
      return origCancel(...args)
    })

    const stopAckPromise = s.pushStop(s.turn1Id)
    await cancelEntered.promise
    await Promise.resolve()

    s.h.finishLatestInboundTurn(s.selected, 'TURN1_COMPLETED_BEFORE_STOP')
    s.publishHookRow(s.paneKey, 'done', s.turn1Id + 500)
    await expect.poll(() => s.seam.replyTarget(s.paneKey)?.turnId ?? null).toBeNull()
    const turn2StartedAt = s.turn1Id + 5_000
    s.setWorking(true)
    s.publishHookRow(s.paneKey, 'working', turn2StartedAt)
    await expect.poll(() => s.seam.replyTarget(s.paneKey)?.turnId ?? null).toBe(turn2StartedAt)

    gateRelease.resolve()
    const stopAck = await stopAckPromise

    expect(s.seam.replyTarget(s.paneKey)?.turnId).toBe(turn2StartedAt)
    expect(stopAck.ackData).toEqual({ toast: { type: 'info', content: 'No active turn to stop.' } })
    expect(s.cancelCalls).toHaveLength(0)
  })

  it('A4 entry guard: Stop arriving AFTER unpairing is refused at LarkRouter without cancelling Turn 1', async () => {
    const APP_ID = 'cli_a1b2c3d4e5f60094'
    const OWNER = 'ou_owner_6526a_4'
    const s = await bootActiveOwnerTurn('a4', APP_ID, OWNER)

    await s.svc.updateAppMetadata(APP_ID, { ownerOpenId: undefined })
    const stopAck = await s.pushStop(s.turn1Id)

    expect(stopAck.ackData).toEqual({
      toast: {
        type: 'warning',
        content: 'This private conversation is no longer available to you.'
      }
    })
    expect(s.cancelCalls).toHaveLength(0)
  })

  it('A5 valid pairing legitimate Stop positive control -> cancels running Turn 1 AND patches status card to Stopped', async () => {
    const APP_ID = 'cli_a1b2c3d4e5f60095'
    const OWNER = 'ou_owner_6526a_5'
    const s = await bootActiveOwnerTurn('a5', APP_ID, OWNER)

    const patchesBefore = s.server.ops.filter(
      (op) => op.kind === 'patch' && op.messageId === s.statusCardMsgId
    ).length
    const stopAck = await s.pushStop(s.turn1Id)
    await expect
      .poll(() =>
        s.server.ops
          .filter((op) => op.kind === 'patch' && op.messageId === s.statusCardMsgId)
          .slice(patchesBefore)
          .some((op) => op.content?.includes('Stopped'))
      )
      .toBe(true)
    const stoppedPatches = s.server.ops
      .filter((op) => op.kind === 'patch' && op.messageId === s.statusCardMsgId)
      .slice(patchesBefore)

    expect(stopAck.ackData).toEqual({ toast: { type: 'info', content: 'Stopping…' } })
    expect(s.cancelCalls).toHaveLength(1)
    expect(s.cancelCalls[0]).toEqual({ sessionId: s.selected, ownerOpenIdAtCancel: OWNER })
    expect(stoppedPatches.length).toBeGreaterThanOrEqual(1)
  })
  it.each([false, true])(
    'keeps unconfigured legacy default Stop safe; metadata conflict=%s',
    async (conflict) => {
      const appId = 'cli_a1b2c3d4e5f60096'
      const owner = 'ou_legacy_stop_owner'
      const s = await bootActiveOwnerTurn('legacy', appId, owner, true)
      const entered = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      s.setCurrentWorkHook(async () => {
        entered.resolve()
        await release.promise
      })
      const stopping = s.pushStop(s.turn1Id)
      await entered.promise
      if (conflict) {
        s.bot.larkApps = [{ appId, region: 'lark', ownerOpenId: 'ou_legacy_new_owner' }]
      }
      release.resolve()
      const result = await stopping
      expect(result.ackData).toEqual({
        toast: { type: 'info', content: conflict ? 'No active turn to stop.' : 'Stopping…' }
      })
      expect(s.cancelCalls).toHaveLength(conflict ? 0 : 1)
      if (!conflict) {
        await vi.waitFor(() =>
          expect(
            s.server.ops.some(
              (op) =>
                op.kind === 'patch' &&
                op.messageId === s.statusCardMsgId &&
                op.content?.includes('Stopped')
            )
          ).toBe(true)
        )
      }
    }
  )
})
