// Costly-regression tests for connector delivery receipt preservation (H4/M4a), Home Chat transitions (R1a),
// stale gone-chat settlement (R1b), and queued host-mutation switch cancellation (N2).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { journalOpenRefusal } from '../native-chat/agent-session-journal/replay/journal-open-failure'
import { HOST_TEST_SESSION as SESSION } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { chatPaneKey } from './external-conversation-chat'
import type { UnlinkedConversation } from './external-conversation-host'
import { writeLinkFact } from './external-conversation-link-writes'
import {
  attachClaudeTab,
  BOT_ID,
  createAgentSwitchHarness,
  journalUserTexts,
  settleInitialTurn,
  SLACK_THREAD,
  WORKTREE_ID
} from './external-conversation-bot-agent-switch.test-fixture'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!()
  }
})

const createHarness = (options?: Parameters<typeof createAgentSwitchHarness>[1]) =>
  createAgentSwitchHarness(cleanups, options)

describe('connector delivery receipt preservation, Home transitions, gone-chat settlement, and queued switch cancel', () => {
  it('preserves completed receipt and avoids duplicate delivery when post-accept inventory reads throw (H4)', async () => {
    let throwFolderReads = false
    const published: string[] = []
    const h = await createHarness({
      initialAgent: 'claude',
      onFolderRead: () => {
        if (throwFolderReads) {
          throw new Error('inventory_getter_unavailable')
        }
      },
      publishTab: async (input) => {
        input.workspaceAuthority?.check()
        published.push(input.sessionId)
        await h.rig.host.tabs.setSessionTabVisibility(input.sessionId, true)
        input.workspaceAuthority?.committed()
      }
    })
    await settleInitialTurn(h)
    await h.rig.host.tabs.setSessionTabVisibility(SESSION, false)
    await h.rig.store.backfillBackgroundSessions(() => false)
    expect(h.rig.store.isSessionExplicitlyClosed(SESSION)).toBe(true)

    const origSend = h.rig.host.send.bind(h.rig.host)
    vi.spyOn(h.rig.host, 'send').mockImplementationOnce(async (...args) => {
      const result = await origSend(...args)
      throwFolderReads = true
      return result
    })

    const deliveryId = 'd-h4-post-accept-store-throw'
    expect(
      await h.seam.send(h.host, SLACK_THREAD, deliveryId, {
        text: 'Deliver once despite read fail'
      })
    ).toEqual({ outcome: 'accepted' })
    expect(
      h.db.mutationReceipts.getMutationReceipt(
        'connector:slack',
        JSON.stringify([SLACK_THREAD.externalId, deliveryId])
      )?.state
    ).toBe('completed')

    // Restore the getter and replay the exact same delivery ID: must not dispatch a second turn.
    throwFolderReads = false
    expect(
      await h.seam.send(h.host, SLACK_THREAD, deliveryId, {
        text: 'Deliver once despite read fail'
      })
    ).toEqual({ outcome: 'accepted' })
    await eventually(async () =>
      expect(
        (await journalUserTexts(h.rig)).filter((text) =>
          text.includes('Deliver once despite read fail')
        )
      ).toHaveLength(1)
    )
    expect(published).toEqual([])
  })

  it('discards pending receipt on synchronous cold lookup throw so retry delivers once (M4a)', async () => {
    let failNextFolderRead = false
    const h = await createHarness({
      initialAgent: 'claude',
      onFolderRead: () => {
        if (failNextFolderRead) {
          throw new Error('cold_inventory_boom')
        }
      }
    })
    await settleInitialTurn(h)

    const deliveryId = 'd-m4a-cold-sync-throw'
    failNextFolderRead = true
    await expect(
      h.seam.send(h.host, SLACK_THREAD, deliveryId, { text: 'Retry after cold lookup error' })
    ).rejects.toThrow('cold_inventory_boom')
    expect(
      h.db.mutationReceipts.getMutationReceipt(
        'connector:slack',
        JSON.stringify([SLACK_THREAD.externalId, deliveryId])
      )
    ).toBeUndefined()

    failNextFolderRead = false
    expect(
      await h.seam.send(h.host, SLACK_THREAD, deliveryId, {
        text: 'Retry after cold lookup error'
      })
    ).toEqual({ outcome: 'accepted' })
    await eventually(async () =>
      expect(
        (await journalUserTexts(h.rig)).filter((text) =>
          text.includes('Retry after cold lookup error')
        )
      ).toHaveLength(1)
    )
  })

  it('follows a deliberately replaced Home Chat on direct send and still refuses concurrent foreign rebinds (R1a)', async () => {
    const legacyHome = 'legacy-home-chat-a'
    const ensureEntered = Promise.withResolvers<void>()
    const ensureRelease = Promise.withResolvers<void>()
    let gateEnsure = false
    const h = await createHarness({
      initialAgent: 'claude',
      botOverrides: { chatSessionId: SESSION },
      linkOverrides: {
        sessionId: legacyHome,
        paneKey: chatPaneKey(legacyHome),
        bot: { kind: 'bot-chat', botId: BOT_ID }
      },
      beforeChatEnsure: async () => {
        if (gateEnsure) {
          gateEnsure = false
          ensureEntered.resolve()
          await ensureRelease.promise
        }
      }
    })
    await settleInitialTurn(h)

    // 1) Direct send with legacy bot-chat link A succeeds on current Home B and updates link to B.
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-r1a-home-follow', { text: 'Follow new Home B' })
    ).toEqual({ outcome: 'accepted' })
    await eventually(async () =>
      expect(
        (await journalUserTexts(h.rig)).some((text) => text.includes('Follow new Home B'))
      ).toBe(true)
    )
    expect(h.link()?.sessionId).toBe(SESSION)

    // 2) Conflict sub-case: while Home B -> Home C transition is awaiting ensure, concurrent rebind to D is refused.
    const nextHome = 'next-home-chat-c'
    const foreignChat = 'foreign-chat-d'
    await attachClaudeTab(h.rig, nextHome, '019fd532-7c11-7a90-b6de-4e1a2c3d5f41')
    await attachClaudeTab(h.rig, foreignChat, '019fd532-7c11-7a90-b6de-4e1a2c3d5f42')
    h.setBot({ chatSessionId: nextHome })
    gateEnsure = true
    const racedSend = h.seam.send(h.host, SLACK_THREAD, 'd-r1a-home-conflict', {
      text: 'Superseded Home transition'
    })
    await ensureEntered.promise
    expect(
      h.seam.adoptRun(
        SLACK_THREAD,
        {
          worktreeId: WORKTREE_ID,
          sessionId: foreignChat,
          agent: 'claude',
          bot: { kind: 'bot', botId: BOT_ID }
        },
        'Concurrent rebind to D'
      )
    ).toBe(true)
    ensureRelease.resolve()
    expect(await racedSend).toEqual({ outcome: 'refused', reason: 'agent_not_reachable' })
    expect(h.link()?.sessionId).toBe(foreignChat)
  })

  it('keeps replacement binding and suppresses unlink notification on stale CHAT_GONE_REFUSAL (R1b)', async () => {
    for (const freesGoneChats of [true, false] as const) {
      const missingSession = `deleted-session-${String(freesGoneChats)}`
      const unlinked: UnlinkedConversation[] = []
      const ensureEntered = Promise.withResolvers<void>()
      const ensureRelease = Promise.withResolvers<void>()
      let gateEnsure = false
      const h = await createHarness({
        initialAgent: 'claude',
        linkOverrides: {
          sessionId: missingSession,
          paneKey: chatPaneKey(missingSession)
        },
        freesGoneChats: () => freesGoneChats,
        onUnlinked: (dropped) => unlinked.push(dropped),
        beforeChatEnsure: async () => {
          if (gateEnsure) {
            gateEnsure = false
            ensureEntered.resolve()
            await ensureRelease.promise
          }
        }
      })
      await settleInitialTurn(h)

      gateEnsure = true
      const staleSend = h.seam.send(h.host, SLACK_THREAD, `d-r1b-${String(freesGoneChats)}`, {
        text: 'Send to deleted session A'
      })
      await ensureEntered.promise
      // Rebind key from deleted session A to live session B before ensure resolves.
      expect(
        h.seam.adoptRun(
          SLACK_THREAD,
          {
            worktreeId: WORKTREE_ID,
            sessionId: SESSION,
            agent: 'claude',
            bot: { kind: 'bot', botId: BOT_ID }
          },
          'Rebound to live B'
        )
      ).toBe(true)
      ensureRelease.resolve()

      expect(await staleSend).toEqual({ outcome: 'refused', reason: 'agent_not_reachable' })
      expect(h.link()?.sessionId).toBe(SESSION)
      expect(unlinked).toEqual([])
    }
  })

  it('leaves no stale pendingAgentSwitch when cancelled while host mutation is queued after switch selection (N2)', async () => {
    const h = await createHarness({ initialAgent: 'claude' })
    await settleInitialTurn(h)

    // 1) Hold host.send AFTER resolveSwitch picked codex and BEFORE beforeRun executes, then cancel the lane.
    h.setBot({ agent: 'codex', launch: { model: 'gpt-6.2-sol' } })
    const origSend = h.rig.host.send.bind(h.rig.host)
    const queuedEntered = Promise.withResolvers<void>()
    const queuedRelease = Promise.withResolvers<void>()
    let selectedTargetAgent: string | undefined
    vi.spyOn(h.rig.host, 'send').mockImplementationOnce(async (caller, params) => {
      selectedTargetAgent =
        'targetSelection' in params &&
        params.targetSelection &&
        typeof params.targetSelection === 'object' &&
        'agent' in params.targetSelection &&
        typeof params.targetSelection.agent === 'string'
          ? params.targetSelection.agent
          : undefined
      queuedEntered.resolve()
      await queuedRelease.promise
      return origSend(caller, params)
    })

    const sendPromise = h.seam.send(h.host, SLACK_THREAD, 'd-n2-queued-cancel', {
      text: 'Cancel while host mutation is queued'
    })
    await queuedEntered.promise
    expect(selectedTargetAgent).toBe('codex')
    // Selection ran, yet pendingAgentSwitch is not persisted before beforeRun passes.
    expect(h.link()?.pendingAgentSwitch).toBeUndefined()

    const cancelPromise = h.seam.cancel(h.host, SLACK_THREAD, 'cancel-queued-mutation')
    queuedRelease.resolve()
    const [cancelled, sent] = await Promise.all([cancelPromise, sendPromise])
    expect(cancelled.outcome).not.toBe('refused')
    expect(sent).toEqual({ outcome: 'refused', reason: 'conversation_cancelled' })
    expect(h.link()?.pendingAgentSwitch).toBeUndefined()

    // 2) If beforeRun commits pendingAgentSwitch and the host then refuses pre-admission, rollback clears our marker.
    vi.spyOn(h.rig.host, 'send').mockImplementationOnce(async (_caller, params) => {
      params.beforeRun?.()
      expect(h.link()?.pendingAgentSwitch?.agent).toBe('codex')
      return {
        ok: false,
        refusal: journalOpenRefusal(Object.assign(new Error('disk full'), { code: 'SQLITE_FULL' }))
      }
    })
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-n2-refused-rollback', {
        text: 'Refused at journal writer'
      })
    ).toEqual({ outcome: 'refused', reason: 'disk_full' })
    expect(h.link()?.pendingAgentSwitch).toBeUndefined()

    // 3) Rollback on refusal must not clobber a newer concurrent pendingAgentSwitch marker.
    vi.spyOn(h.rig.host, 'send').mockImplementationOnce(async (_caller, params) => {
      params.beforeRun?.()
      expect(h.link()?.pendingAgentSwitch?.agent).toBe('codex')
      const link = h.link()!
      link.pendingAgentSwitch = { agent: 'gemini', baseFence: 99 }
      return {
        ok: false,
        refusal: journalOpenRefusal(Object.assign(new Error('disk full'), { code: 'SQLITE_FULL' }))
      }
    })
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-n2-preserve-newer-switch', {
        text: 'Refused after newer switch recorded'
      })
    ).toEqual({ outcome: 'refused', reason: 'disk_full' })
    expect(h.link()?.pendingAgentSwitch).toEqual({ agent: 'gemini', baseFence: 99 })
  })

  it('handles identical prior switch, restores different prior switch, and honors equal-value ownership (N2.1)', async () => {
    const diskFull = () =>
      ({
        ok: false as const,
        refusal: journalOpenRefusal(Object.assign(new Error('disk full'), { code: 'SQLITE_FULL' }))
      }) as const
    const h = await createHarness({ initialAgent: 'claude' })
    await settleInitialTurn(h)
    const baseFence = h.rig.store.getRecord(SESSION)?.providerSwitchedAtFence
    const codexMarker = {
      agent: 'codex' as const,
      ...(baseFence !== undefined ? { baseFence } : {})
    }
    h.setBot({ agent: 'codex', launch: { model: 'gpt-6.2-sol' } })

    // (a) Identical pre-existing pendingAgentSwitch: no-op write installs no undo, so refusal keeps the earlier marker.
    writeLinkFact(h.linkStore, SLACK_THREAD, { pendingAgentSwitch: codexMarker })
    vi.spyOn(h.rig.host, 'send').mockImplementationOnce(async (_caller, params) => {
      params.beforeRun?.()
      return diskFull()
    })
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-n21-noop-keep', { text: 'No-op switch refusal' })
    ).toEqual({ outcome: 'refused', reason: 'disk_full' })
    expect(h.link()?.pendingAgentSwitch).toEqual(codexMarker)

    // (b) Different pre-existing pendingAgentSwitch: refusal restores the prior marker instead of clearing to undefined.
    const priorGemini = {
      agent: 'gemini' as const,
      ...(baseFence !== undefined ? { baseFence } : {})
    }
    writeLinkFact(h.linkStore, SLACK_THREAD, { pendingAgentSwitch: priorGemini })
    vi.spyOn(h.rig.host, 'send').mockImplementationOnce(async (_caller, params) => {
      params.beforeRun?.()
      expect(h.link()?.pendingAgentSwitch).toEqual(codexMarker)
      return diskFull()
    })
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-n21-restore-prior', {
        text: 'Restore prior marker on refusal'
      })
    ).toEqual({ outcome: 'refused', reason: 'disk_full' })
    expect(h.link()?.pendingAgentSwitch).toEqual(priorGemini)

    // (c) Newer concurrent equal-value write: earlier refusal rollback must not erase the newer write.
    writeLinkFact(h.linkStore, SLACK_THREAD, { pendingAgentSwitch: undefined })
    vi.spyOn(h.rig.host, 'send').mockImplementationOnce(async (_caller, params) => {
      params.beforeRun?.()
      expect(h.link()?.pendingAgentSwitch).toEqual(codexMarker)
      writeLinkFact(h.linkStore, SLACK_THREAD, { pendingAgentSwitch: undefined })
      writeLinkFact(h.linkStore, SLACK_THREAD, { pendingAgentSwitch: codexMarker })
      return diskFull()
    })
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-n21-equal-owner', {
        text: 'Preserve newer equal-value marker'
      })
    ).toEqual({ outcome: 'refused', reason: 'disk_full' })
    expect(h.link()?.pendingAgentSwitch).toEqual(codexMarker)
  })

  it('compensates partial pendingAgentSwitch write when verification read throws inside commitPending (N2.2)', async () => {
    let throwOnceOnCodexMarker = false
    let threwOnVerify = false
    let readRawLink: (() => ReturnType<Awaited<ReturnType<typeof createHarness>>['link']>) | null =
      null
    const h = await createHarness({
      initialAgent: 'claude',
      onFolderRead: () => {
        if (throwOnceOnCodexMarker && readRawLink?.()?.pendingAgentSwitch?.agent === 'codex') {
          throwOnceOnCodexMarker = false
          threwOnVerify = true
          throw new Error('verify_read_failed_after_patch')
        }
      }
    })
    readRawLink = h.link
    await settleInitialTurn(h)
    h.setBot({ agent: 'codex', launch: { model: 'gpt-6.2-sol' } })

    throwOnceOnCodexMarker = true
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-n22-partial-write-throw', {
        text: 'Throw on verification read after patch'
      })
    ).toEqual({ outcome: 'refused', reason: 'agent_not_reachable' })
    expect(threwOnVerify).toBe(true)
    expect(h.link()?.pendingAgentSwitch).toBeUndefined()
  })

  it('handles throwing follow-up reads inside GoneChats.settle without rejecting in both modes (R1b)', async () => {
    for (const freesGoneChats of [true, false] as const) {
      const missingSession = `deleted-transient-${String(freesGoneChats)}`
      const unlinked: UnlinkedConversation[] = []
      let readsAfterEnsure = 0
      let armed = false
      let threwOnFollowUp = false
      const h = await createHarness({
        initialAgent: 'claude',
        linkOverrides: { sessionId: missingSession, paneKey: chatPaneKey(missingSession) },
        freesGoneChats: () => freesGoneChats,
        onUnlinked: (dropped) => unlinked.push(dropped),
        beforeChatEnsure: async () => {
          armed = true
        },
        onFolderRead: () => {
          if (!armed) {
            return
          }
          readsAfterEnsure += 1
          if (readsAfterEnsure >= 2) {
            threwOnFollowUp = true
            throw new Error('transient_gone_settle_read_fail')
          }
        }
      })
      await settleInitialTurn(h)

      expect(
        await h.seam.send(h.host, SLACK_THREAD, `d-r1b-transient-${String(freesGoneChats)}`, {
          text: 'Deleted session with transient follow-up read error'
        })
      ).toEqual({ outcome: 'refused', reason: 'agent_not_reachable' })
      expect(readsAfterEnsure).toBeGreaterThanOrEqual(1)
      if (freesGoneChats) {
        expect(threwOnFollowUp).toBe(true)
        expect(h.link()?.sessionId).toBe(missingSession)
      } else {
        expect(threwOnFollowUp).toBe(false)
        expect(unlinked).toEqual([
          { source: SLACK_THREAD.source, externalId: SLACK_THREAD.externalId, botId: BOT_ID }
        ])
      }
    }
  })
})
