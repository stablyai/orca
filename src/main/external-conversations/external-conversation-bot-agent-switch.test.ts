import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  HOST_TEST_SESSION as SESSION,
  hostTestAttachParams,
  hostTestOperationId
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { QUEUED_RIG_CALLER } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  appendAssistantReply,
  CLAUDE_HOME,
  createAgentSwitchHarness,
  dispatchedText,
  journalUserTexts,
  listDividers,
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

describe('connector thread agent switch on next inbound message', () => {
  it('lets a busy thread finish its running turn on X, then runs the next turn on Y without losing or duplicating messages', async () => {
    const h = await createHarness({ initialAgent: 'claude' })
    const running = await h.rig.workingSend()
    expect(h.rig.dispatch.mock.calls).toHaveLength(1)

    h.setBot({ agent: 'codex', launch: { model: 'gpt-6.2-sol' } })
    const delivery = await h.seam.send(h.host, SLACK_THREAD, 'delivery-while-busy', {
      text: 'Next turn on Codex'
    })
    expect(delivery).toEqual({ outcome: 'accepted' })

    // Still running on Claude; the inbound message waits rather than steering into Claude.
    expect(h.rig.dispatch.mock.calls).toHaveLength(1)
    expect(h.rig.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(h.link().agent).toBe('claude')

    await appendAssistantReply(h.rig, 'Finished Claude turn cleanly.', 'turn-1')
    await h.rig.settleAccepted(running, 'turn-1')

    await eventually(() => {
      expect(h.rig.dispatch.mock.calls).toHaveLength(2)
      expect(h.rig.store.getRecord(SESSION)?.provider).toBe('codex')
      expect(h.link().agent).toBe('codex')
    })
    const codexCall = h.rig.dispatch.mock.calls[1]!
    expect(codexCall[0].executionOptions?.model).toBe('gpt-6.2-sol')
    expect(dispatchedText(codexCall)).toContain('Finished Claude turn cleanly.')
    expect(dispatchedText(codexCall)).toContain('Next turn on Codex')
    expect(h.link().agent).toBe('codex')

    await h.rig.settleAccepted(codexCall[0].clientMessageId, 'turn-2')
    expect(h.rig.dispatch.mock.calls).toHaveLength(2)
  })

  it('handles two concurrent inbound messages with one switch, one divider, and no duplicates', async () => {
    const h = await createHarness({ initialAgent: 'claude' })
    const first = await h.rig.workingSend()
    await appendAssistantReply(h.rig, 'Prior Claude summary.', 'turn-1')
    await h.rig.settleAccepted(first, 'turn-1')

    h.setBot({ agent: 'codex', launch: { model: 'gpt-6.2-sol' } })
    const [d1, d2] = await Promise.all([
      h.seam.send(h.host, SLACK_THREAD, 'd-concurrent-1', { text: 'First concurrent ask' }),
      h.seam.send(h.host, SLACK_THREAD, 'd-concurrent-2', { text: 'Second concurrent ask' })
    ])
    expect(d1).toEqual({ outcome: 'accepted' })
    expect(d2).toEqual({ outcome: 'accepted' })

    await eventually(() => {
      expect(h.rig.dispatch.mock.calls).toHaveLength(2)
      expect(h.rig.store.getRecord(SESSION)?.provider).toBe('codex')
    })
    const firstCodex = h.rig.dispatch.mock.calls[1]!
    expect(dispatchedText(firstCodex)).toContain('Prior Claude summary.')
    expect(dispatchedText(firstCodex)).toContain('First concurrent ask')
    await h.rig.settleAccepted(firstCodex[0].clientMessageId, 'turn-2')

    await eventually(() => expect(h.rig.dispatch.mock.calls).toHaveLength(3))
    const secondCodex = h.rig.dispatch.mock.calls[2]!
    expect(dispatchedText(secondCodex)).toContain('Second concurrent ask')
    expect(await listDividers(h.rig)).toHaveLength(1)
    expect(h.link().agent).toBe('codex')
  })

  it('reads the bot agent after delivery awaits so a mid-delivery switch-back does not switch', async () => {
    let switchBackDuringEnsure: (() => void) | undefined
    const h = await createHarness({
      initialAgent: 'claude',
      beforeChatEnsure: async () => {
        switchBackDuringEnsure?.()
      }
    })
    await settleInitialTurn(h)
    const before = h.rig.dispatch.mock.calls.length

    h.setBot({ agent: 'codex', launch: { model: 'gpt-6.2-sol' } })
    switchBackDuringEnsure = () => h.setBot({ agent: 'claude', launch: undefined })

    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-stale-read', { text: 'Stay on Claude' })
    ).toEqual({ outcome: 'accepted' })
    await eventually(() => expect(h.rig.dispatch.mock.calls).toHaveLength(before + 1))
    expect(h.rig.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(h.rig.store.getRecord(SESSION)?.providerSwitchedAtFence).toBeUndefined()
    expect(await listDividers(h.rig)).toHaveLength(0)
    expect(h.link().agent).toBe('claude')
  })

  it('marks link.agent and keeps following after a seam restart between accept and handover', async () => {
    const h = await createHarness({ initialAgent: 'claude' })
    const running = await h.rig.workingSend()
    expect(h.rig.dispatch.mock.calls).toHaveLength(1)

    h.setBot({ agent: 'codex', launch: { model: 'gpt-6.2-sol' } })
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-queued-before-restart', {
        text: 'Switch after seam restart'
      })
    ).toEqual({ outcome: 'accepted' })
    expect(h.link().agent).toBe('claude')

    // Simulate a restart / connector toggle: dispose the old seam and install a fresh one.
    const nextSeam = h.replaceSeam()

    await appendAssistantReply(h.rig, 'Finished Claude turn before handover.', 'turn-1')
    await h.rig.settleAccepted(running, 'turn-1')

    await eventually(() => {
      expect(h.rig.dispatch.mock.calls).toHaveLength(2)
      expect(h.rig.store.getRecord(SESSION)?.provider).toBe('codex')
      expect(h.link()).toMatchObject({
        agent: 'codex',
        agentSwitchFence: h.rig.store.getRecord(SESSION)?.providerSwitchedAtFence
      })
      expect(nextSeam.onLinked).toHaveBeenCalledTimes(1)
    })
    await h.rig.settleAccepted(h.rig.dispatch.mock.calls[1]![0].clientMessageId, 'turn-2')

    // A later bot change must keep following the bot on the new seam.
    h.setBot({ agent: 'claude', launch: { model: 'claude-opus-4-8' } })
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-after-restart-switch', {
        text: 'Follow bot back to Claude after restart'
      })
    ).toEqual({ outcome: 'accepted' })
    await eventually(() => {
      expect(h.rig.dispatch.mock.calls).toHaveLength(3)
      expect(h.rig.store.getRecord(SESSION)?.provider).toBe('claude')
      expect(h.link()).toMatchObject({
        agent: 'claude',
        agentSwitchFence: h.rig.store.getRecord(SESSION)?.providerSwitchedAtFence
      })
    })
  })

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

    // 3) Refused (bot paused) and unknown (send throws) deliveries never reopen the closed tab.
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
    expect(
      await h.rig.host.attach(
        QUEUED_RIG_CALLER,
        hostTestAttachParams(null, {
          provider: 'claude',
          agent: 'claude',
          accountHome: CLAUDE_HOME,
          providerHandle: {
            kind: 'claude',
            sessionId: '019fd532-7c11-7a90-b6de-4e1a2c3d5f99',
            leafUuid: null
          },
          location: {
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            wslDistro: null,
            workspaceId: WORKTREE_ID,
            workspaceKind: 'folder'
          },
          envelope: {
            sessionId: otherTab,
            clientOperationId: hostTestOperationId(),
            expectedRuntimeFence: null,
            payloadFingerprint: ''
          }
        })
      )
    ).toMatchObject({ ok: true })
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
          await h.rig.host.tabs.setSessionTabVisibility('unrelated-tab-b', false)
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
})
