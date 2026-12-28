import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConnectorAsker } from '#shared/connectors/connector-cloud-contract'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { HOST_TEST_SESSION as SESSION } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { admitStructuredSessionTabPublication } from '../runtime/session-tabs/chat/structured-session-tab-publication'
import { removeLink } from './external-conversation-links'
import {
  attachClaudeTab,
  BOT_ID,
  createAgentSwitchHarness,
  journalUserTexts,
  settleInitialTurn,
  SLACK_THREAD,
  WORKTREE_ID
} from './external-conversation-bot-agent-switch.test-fixture'

const OWNER_ASKER: ConnectorAsker = {
  userId: 'U_OWNER',
  name: 'Owner',
  role: 'owner',
  place: { kind: 'channel', id: 'C_TEST' },
  text: 'Check image',
  context: []
}

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!()
  }
})

const createHarness = (options?: Parameters<typeof createAgentSwitchHarness>[1]) =>
  createAgentSwitchHarness(cleanups, options)

describe('closed bot side-chat tab reopen and host revalidation', () => {
  it('keeps backgrounded threads hidden, completes accepted receipts even if post-accept ownership lookup throws, and skips reopen on refused/unknown outcomes', async () => {
    const published: { sessionId: string; activate: boolean }[] = []
    let failOwnershipOnReopen = false
    let postAcceptOwnershipThrew = false
    const h = await createHarness({
      initialAgent: 'claude',
      getExistingOrchestrationDb: (db) => {
        if (failOwnershipOnReopen) {
          postAcceptOwnershipThrew = true
          throw new Error('orchestration_db_unavailable')
        }
        return db
      },
      publishTab: async (input) => {
        input.workspaceAuthority?.check()
        published.push({ sessionId: input.sessionId, activate: input.activate })
        await h.rig.host.tabs.setSessionTabVisibility(input.sessionId, true)
        input.workspaceAuthority?.committed()
      }
    })
    await settleInitialTurn(h)

    // 1) H1: If post-accept ownership lookup throws inside reopen(), delivery still succeeds,
    //    the receipt completes, and replaying the receipt writes exactly 1 durable user message.
    await h.rig.host.tabs.setSessionTabVisibility(SESSION, false)
    await h.rig.store.backfillBackgroundSessions(() => false)
    expect(h.rig.store.isSessionExplicitlyClosed(SESSION)).toBe(true)
    const origSend = h.rig.host.send.bind(h.rig.host)
    vi.spyOn(h.rig.host, 'send').mockImplementationOnce(async (...args) => {
      const result = await origSend(...args)
      failOwnershipOnReopen = true
      return result
    })
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-post-accept-throws', {
        text: 'Post accept ownership throw'
      })
    ).toEqual({ outcome: 'accepted' })
    expect(postAcceptOwnershipThrew).toBe(true)
    expect(
      h.db.mutationReceipts.getMutationReceipt(
        'connector:slack',
        JSON.stringify([SLACK_THREAD.externalId, 'd-post-accept-throws'])
      )?.state
    ).toBe('completed')
    await eventually(async () =>
      expect(
        (await journalUserTexts(h.rig)).some((text) => text.includes('Post accept ownership throw'))
      ).toBe(true)
    )
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-post-accept-throws', {
        text: 'Post accept ownership throw'
      })
    ).toEqual({ outcome: 'accepted' })
    expect(
      (await journalUserTexts(h.rig)).filter((text) => text.includes('Post accept ownership throw'))
    ).toHaveLength(1)
    expect(published).toEqual([])
    failOwnershipOnReopen = false

    // 2) Intentionally backgrounded thread stays backgrounded on accepted inbound delivery.
    await h.rig.host.tabs.setSessionTabVisibility(SESSION, false, undefined, { background: true })
    expect(h.rig.store.isSessionInBackground(SESSION)).toBe(true)
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-bg-stays-bg', { text: 'Stay in background' })
    ).toEqual({ outcome: 'accepted' })
    expect(published).toEqual([])
    expect(h.rig.store.isSessionInBackground(SESSION)).toBe(true)

    // 3) Refused (bot paused) and unknown (post-admission failure) deliveries never reopen the tab.
    await h.rig.host.tabs.setSessionTabVisibility(SESSION, false)
    expect(h.rig.store.isSessionExplicitlyClosed(SESSION)).toBe(true)
    h.setBot({ paused: true })
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-refused-paused', { text: 'Paused refusal' })
    ).toEqual({ outcome: 'refused', reason: 'bot_paused' })
    expect(h.rig.store.isSessionExplicitlyClosed(SESSION)).toBe(true)
    h.setBot({ paused: false })

    vi.spyOn(h.rig.host, 'send').mockImplementationOnce(async (_caller, params) => {
      params.beforeRun?.()
      throw new Error('transport_lost')
    })
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-unknown-failure', { text: 'Transport unknown' })
    ).toEqual({ outcome: 'unknown', reason: 'writer_failed' })
    expect(h.rig.store.isSessionExplicitlyClosed(SESSION)).toBe(true)
    expect(published).toEqual([])
  })

  it('reopens a closed tab despite unrelated tab hides during delivery, but suppresses reopen if the target tab opens and re-closes', async () => {
    const published: { sessionId: string; activate: boolean }[] = []
    let beforePublishCheck: (() => Promise<void>) | undefined
    let authorityRejected = false
    const h = await createHarness({
      initialAgent: 'claude',
      publishTab: async (input) => {
        await beforePublishCheck?.()
        try {
          input.workspaceAuthority?.check()
        } catch (error) {
          authorityRejected = true
          throw error
        }
        published.push({ sessionId: input.sessionId, activate: input.activate })
        await h.rig.host.tabs.setSessionTabVisibility(input.sessionId, true)
        input.workspaceAuthority?.committed()
      }
    })
    await settleInitialTurn(h)
    const otherTab = 'unrelated-tab-b'
    await attachClaudeTab(h.rig, otherTab)
    await h.rig.host.tabs.setSessionTabVisibility(otherTab, true)
    await h.rig.host.tabs.setSessionTabVisibility(SESSION, false)
    await h.rig.store.backfillBackgroundSessions(() => false)
    expect(h.rig.store.isSessionExplicitlyClosed(SESSION)).toBe(true)

    const holdSendOnce = async (
      duringSend: () => Promise<void>,
      deliveryId: string,
      text: string
    ) => {
      const origSend = h.rig.host.send.bind(h.rig.host)
      const entered = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      vi.spyOn(h.rig.host, 'send').mockImplementationOnce(async (...args) => {
        entered.resolve()
        await release.promise
        return origSend(...args)
      })
      const pending = h.seam.send(h.host, SLACK_THREAD, deliveryId, { text })
      await entered.promise
      await duringSend()
      release.resolve()
      return pending
    }

    // 1) M4: Hiding unrelated tab B while A's send is in flight must NOT suppress A's reopen.
    expect(
      await holdSendOnce(
        async () => {
          await h.rig.host.tabs.setSessionTabVisibility(otherTab, false)
        },
        'd-unrelated-hide',
        'Reopen despite tab B hide'
      )
    ).toEqual({ outcome: 'accepted' })
    expect(published).toEqual([{ sessionId: SESSION, activate: false }])
    expect(h.rig.store.isSessionTabVisible(SESSION)).toBe(true)

    // 2) M4: Opening and re-closing A while A's send is in flight suppresses A's reopen.
    await h.rig.host.tabs.setSessionTabVisibility(SESSION, false)
    expect(h.rig.store.isSessionExplicitlyClosed(SESSION)).toBe(true)
    expect(
      await holdSendOnce(
        async () => {
          await h.rig.host.tabs.setSessionTabVisibility(SESSION, true)
          await h.rig.host.tabs.setSessionTabVisibility(SESSION, false)
        },
        'd-target-reclosed',
        'Stay closed after user reclose'
      )
    ).toEqual({ outcome: 'accepted' })
    expect(published).toHaveLength(1)
    expect(h.rig.store.isSessionExplicitlyClosed(SESSION)).toBe(true)

    // 3) M5: Opening and re-closing A right before the serialized publication authority check aborts publication.
    beforePublishCheck = async () => {
      beforePublishCheck = undefined
      await h.rig.host.tabs.setSessionTabVisibility(SESSION, true)
      await h.rig.host.tabs.setSessionTabVisibility(SESSION, false)
    }
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-raced-publish-authority', {
        text: 'Abort stale publication'
      })
    ).toEqual({ outcome: 'accepted' })
    expect(authorityRejected).toBe(true)
    expect(published).toHaveLength(1)
    expect(h.rig.store.isSessionExplicitlyClosed(SESSION)).toBe(true)
  })

  it('captures baseline before async prepare and enforces the revocable writer fence on unlink before journal commit', async () => {
    const projected: string[] = []
    const h = await createHarness({
      initialAgent: 'claude',
      publishTab: async (input) => {
        const admitted = await admitStructuredSessionTabPublication(
          { sessionId: input.sessionId, workspaceAuthority: input.workspaceAuthority },
          async () => {}
        )
        if (!admitted.eligible()) {
          throw new Error('Chat tab publication was superseded')
        }
        projected.push(input.sessionId)
      }
    })
    await settleInitialTurn(h)
    await h.rig.host.tabs.setSessionTabVisibility(SESSION, true)
    await h.rig.store.backfillBackgroundSessions(() => false)

    // 1) M5 before prepare(): closing a visible tab during async prepare() keeps it closed.
    expect(
      await h.seam.send(
        h.host,
        SLACK_THREAD,
        'd-closed-in-prepare',
        { text: 'Closed during prepare' },
        async () => {
          await h.rig.host.tabs.setSessionTabVisibility(SESSION, false)
          return OWNER_ASKER
        }
      )
    ).toEqual({ outcome: 'accepted' })
    expect(h.rig.store.isSessionExplicitlyClosed(SESSION)).toBe(true)
    expect(projected).toEqual([])

    // 2) M5 before prepare(): opening & re-closing a closed tab during async prepare() keeps it closed (send & start).
    expect(
      await h.seam.send(
        h.host,
        SLACK_THREAD,
        'd-reclosed-in-prepare',
        { text: 'Reclosed during prepare' },
        async () => {
          await h.rig.host.tabs.setSessionTabVisibility(SESSION, true)
          await h.rig.host.tabs.setSessionTabVisibility(SESSION, false)
          return OWNER_ASKER
        }
      )
    ).toEqual({ outcome: 'accepted' })
    expect(h.rig.store.isSessionExplicitlyClosed(SESSION)).toBe(true)
    expect(projected).toEqual([])

    const startedExisting = await h.seam.start(
      h.host,
      SLACK_THREAD,
      'd-start-reclosed-in-prepare',
      {
        agent: 'claude',
        target: { kind: 'bot', botId: BOT_ID },
        prompt: 'Start reusing closed chat during prepare'
      },
      async () => {
        await h.rig.host.tabs.setSessionTabVisibility(SESSION, true)
        await h.rig.host.tabs.setSessionTabVisibility(SESSION, false)
        return OWNER_ASKER
      }
    )
    expect(startedExisting.initial).toEqual({ outcome: 'accepted' })
    expect(h.rig.store.isSessionExplicitlyClosed(SESSION)).toBe(true)
    expect(projected).toEqual([])

    // 2b) R2: A rejected preliminary lookup (pressItemAsk) disposes the early store observer without leaking listeners.
    let activeTabListeners = 0
    const origOnRecordsChanged = h.rig.store.onRecordsChanged.bind(h.rig.store)
    vi.spyOn(h.rig.store, 'onRecordsChanged').mockImplementation((listener) => {
      activeTabListeners += 1
      const unsub = origOnRecordsChanged(listener)
      let released = false
      return () => {
        if (!released) {
          released = true
          activeTabListeners -= 1
        }
        unsub()
      }
    })
    h.host.bots!.pressItemAsk = async () => {
      expect(activeTabListeners).toBeGreaterThan(0)
      throw new Error('item_store_failed')
    }
    await expect(
      h.seam.send(h.host, SLACK_THREAD, 'd-press-rejects', {
        text: 'Press choice',
        choice: { postId: 'item-ask:item-1:1', index: 0 }
      })
    ).rejects.toThrow('item_store_failed')
    expect(activeTabListeners).toBe(0)
    vi.restoreAllMocks()

    // 3) M5 writer fence: unlinking AFTER the main-queue check and BEFORE journalDatabase.effects applies aborts commit.
    const reopenedAtBefore = h.rig.store.getRecord(SESSION)?.reopenedAt
    const journalDb = h.rig.host.deps.journalDatabase!
    const origEffects = journalDb.effects.bind(journalDb)
    let intercepted = false
    vi.spyOn(journalDb, 'effects').mockImplementation(async (effects) => {
      const isTabOpen = effects.some(
        (effect) =>
          effect.kind === 'store' &&
          effect.mutation.input.kind === 'command' &&
          effect.mutation.input.command.kind === 'tab-visibility' &&
          effect.mutation.input.command.visible === true
      )
      if (!intercepted && isTabOpen) {
        intercepted = true
        removeLink(h.linkStore, SLACK_THREAD)
      }
      return origEffects(effects)
    })
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-writer-fence-unlink', {
        text: 'Unlinked before writer effect'
      })
    ).toEqual({ outcome: 'accepted' })
    expect(intercepted).toBe(true)
    expect(h.rig.store.isSessionTabVisible(SESSION)).toBe(false)
    expect(h.rig.store.isSessionExplicitlyClosed(SESSION)).toBe(true)
    expect(h.rig.store.getRecord(SESSION)?.reopenedAt).toBe(reopenedAtBefore)
    expect(projected).toEqual([])
  })

  it('re-resolves replaced or initially-null hosts after deferred image I/O, skips reopen after swap+reclose, and aborts cleanly on cancel', async () => {
    const published: string[] = []
    let imageHook: ((signal: AbortSignal) => Promise<string[]>) | undefined
    const h = await createHarness({
      initialAgent: 'claude',
      askerImages: async ({ signal }) => (imageHook ? imageHook(signal) : []),
      publishTab: async (input) => {
        input.workspaceAuthority?.check()
        published.push(input.sessionId)
        input.workspaceAuthority?.committed()
      }
    })
    await settleInitialTurn(h)

    // 1) N2 + L3: Cancelling during deferred image I/O resolves immediately on abort signal (no 5s timeout) and writes no pendingAgentSwitch.
    h.setBot({ agent: 'codex', launch: { model: 'gpt-6.2-sol' } })
    const cancelEntered = Promise.withResolvers<void>()
    imageHook = async (signal) => {
      cancelEntered.resolve()
      await new Promise<void>((resolve) => {
        if (signal.aborted) {
          resolve()
          return
        }
        signal.addEventListener('abort', () => resolve(), { once: true })
      })
      return []
    }
    const linkSnapshotBefore = structuredClone(h.link())
    const cancelledSend = h.seam.send(h.host, SLACK_THREAD, 'd-cancel-images', {
      text: 'Cancel during image fetch',
      asker: OWNER_ASKER
    })
    await cancelEntered.promise
    const cancelOutcome = await h.seam.cancel(h.host, SLACK_THREAD, 'cancel-img-op')
    const sendOutcome = await cancelledSend
    expect(cancelOutcome.outcome).not.toBe('refused')
    expect(sendOutcome).toEqual({ outcome: 'refused', reason: 'conversation_cancelled' })
    expect(h.link()).toEqual(linkSnapshotBefore)
    expect(h.link()?.pendingAgentSwitch).toBeUndefined()
    h.setBot({ agent: 'claude', launch: undefined })

    // 2) N1 (initially null -> live host): host appears during image I/O and receives the delivery.
    h.setChatHost(null)
    const nullEntered = Promise.withResolvers<void>()
    const nullRelease = Promise.withResolvers<void>()
    imageHook = async () => {
      nullEntered.resolve()
      await nullRelease.promise
      return []
    }
    const fromNullSend = h.seam.send(h.host, SLACK_THREAD, 'd-null-to-live', {
      text: 'Arrived when host came up',
      asker: { ...OWNER_ASKER, text: 'Arrived when host came up' }
    })
    await nullEntered.promise
    h.setChatHost(h.rig.host)
    nullRelease.resolve()
    expect(await fromNullSend).toEqual({ outcome: 'accepted' })
    await eventually(async () =>
      expect(
        (await journalUserTexts(h.rig)).some((text) => text.includes('Arrived when host came up'))
      ).toBe(true)
    )

    // 3) N1 + M5 (host replacement A -> B with publishTab enabled): dispatches to B, and opening+closing on B MUST NOT reopen.
    await h.rig.host.tabs.setSessionTabVisibility(SESSION, false)
    await h.rig.store.backfillBackgroundSessions(() => false)
    expect(h.rig.store.isSessionExplicitlyClosed(SESSION)).toBe(true)
    const rigB = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      location: {
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        wslDistro: null,
        workspaceId: WORKTREE_ID,
        workspaceKind: 'folder'
      }
    })
    cleanups.push(() => rigB.dispose())
    await rigB.host.tabs.setSessionTabVisibility(SESSION, false)
    await rigB.store.backfillBackgroundSessions(() => false)
    const swapEntered = Promise.withResolvers<void>()
    const swapRelease = Promise.withResolvers<void>()
    imageHook = async () => {
      swapEntered.resolve()
      await swapRelease.promise
      return []
    }
    const swappedSend = h.seam.send(h.host, SLACK_THREAD, 'd-host-swap', {
      text: 'Delivered to replacement host B',
      asker: { ...OWNER_ASKER, text: 'Delivered to replacement host B' }
    })
    await swapEntered.promise
    h.setChatHost(rigB.host)
    await rigB.host.tabs.setSessionTabVisibility(SESSION, true)
    await rigB.host.tabs.setSessionTabVisibility(SESSION, false)
    expect(rigB.store.isSessionExplicitlyClosed(SESSION)).toBe(true)
    swapRelease.resolve()
    expect(await swappedSend).toEqual({ outcome: 'accepted' })
    await eventually(async () =>
      expect(
        (await journalUserTexts(rigB)).some((text) =>
          text.includes('Delivered to replacement host B')
        )
      ).toBe(true)
    )
    expect(
      (await journalUserTexts(h.rig)).some((text) =>
        text.includes('Delivered to replacement host B')
      )
    ).toBe(false)
    expect(published).toEqual([])
    expect(rigB.store.isSessionExplicitlyClosed(SESSION)).toBe(true)
  })
})
