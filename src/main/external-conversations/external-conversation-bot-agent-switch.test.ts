import { afterEach, describe, expect, it } from 'vitest'
import type { ConnectorAsker } from '#shared/connectors/connector-cloud-contract'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { HOST_TEST_SESSION as SESSION } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  appendAssistantReply,
  attachClaudeTab,
  BOT_ID,
  createAgentSwitchHarness,
  dispatchedText,
  journalUserTexts,
  listDividers,
  settleInitialTurn,
  SLACK_THREAD,
  WORKTREE_ID
} from './external-conversation-bot-agent-switch.test-fixture'

const OWNER_ASKER: ConnectorAsker = {
  userId: 'U_OWNER',
  name: 'Owner',
  role: 'owner',
  place: { kind: 'channel', id: 'C_TEST' },
  text: 'Check binding',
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
    expect(h.link()?.agent).toBe('claude')

    await appendAssistantReply(h.rig, 'Finished Claude turn cleanly.', 'turn-1')
    await h.rig.settleAccepted(running, 'turn-1')

    await eventually(() => {
      expect(h.rig.dispatch.mock.calls).toHaveLength(2)
      expect(h.rig.store.getRecord(SESSION)?.provider).toBe('codex')
      expect(h.link()?.agent).toBe('codex')
    })
    const codexCall = h.rig.dispatch.mock.calls[1]!
    expect(codexCall[0].executionOptions?.model).toBe('gpt-6.2-sol')
    expect(dispatchedText(codexCall)).toContain('Finished Claude turn cleanly.')
    expect(dispatchedText(codexCall)).toContain('Next turn on Codex')
    expect(h.link()?.agent).toBe('codex')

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
    expect(h.link()?.agent).toBe('codex')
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
    expect(h.link()?.agent).toBe('claude')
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
    expect(h.link()?.agent).toBe('claude')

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

  it('aborts cancelled delivery after beforeChatEnsure without persisting pendingAgentSwitch', async () => {
    const ensureEntered = Promise.withResolvers<void>()
    const ensureRelease = Promise.withResolvers<void>()
    let gateEnsure = false
    const h = await createHarness({
      initialAgent: 'claude',
      beforeChatEnsure: async () => {
        if (gateEnsure) {
          gateEnsure = false
          ensureEntered.resolve()
          await ensureRelease.promise
        }
      }
    })
    await settleInitialTurn(h)

    h.setBot({ agent: 'codex', launch: { model: 'gpt-6.2-sol' } })
    const linkBefore = structuredClone(h.link())
    gateEnsure = true
    const sendPromise = h.seam.send(h.host, SLACK_THREAD, 'd-cancel-after-ensure', {
      text: 'Cancel while ensuring host'
    })
    await ensureEntered.promise
    const cancelPromise = h.seam.cancel(h.host, SLACK_THREAD, 'cancel-after-ensure')
    ensureRelease.resolve()
    const [cancelled, sent] = await Promise.all([cancelPromise, sendPromise])
    expect(cancelled.outcome).not.toBe('refused')
    expect(sent).toEqual({ outcome: 'refused', reason: 'conversation_cancelled' })
    expect(h.link()).toEqual(linkBefore)
    expect(h.link()?.pendingAgentSwitch).toBeUndefined()
  })

  it('blocks stale same-host rebinds and allows fresh side-chat starts across host replacement unless conflicted', async () => {
    const published: string[] = []
    let imageHook: ((signal: AbortSignal) => Promise<string[]>) | undefined
    let nextFreshSession = 'fresh-session-1'
    const h = await createHarness({
      initialAgent: 'claude',
      askerImages: async ({ signal }) => (imageHook ? imageHook(signal) : []),
      openSessionId: () => nextFreshSession,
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

    // 1) R1a: Same-host rebind (chat A -> chat B) during suspended image fetch must NOT overwrite B or reopen A.
    const chatB = 'rebound-chat-b'
    await attachClaudeTab(h.rig, chatB, '019fd532-7c11-7a90-b6de-4e1a2c3d5f88')
    const rebindEntered = Promise.withResolvers<void>()
    const rebindRelease = Promise.withResolvers<void>()
    imageHook = async () => {
      rebindEntered.resolve()
      await rebindRelease.promise
      return []
    }
    const staleSend = h.seam.send(h.host, SLACK_THREAD, 'd-same-host-rebind', {
      text: 'Stale message for A',
      asker: { ...OWNER_ASKER, text: 'Stale message for A' }
    })
    await rebindEntered.promise
    expect(
      h.seam.adoptRun(
        SLACK_THREAD,
        {
          worktreeId: WORKTREE_ID,
          sessionId: chatB,
          agent: 'claude',
          bot: { kind: 'bot', botId: BOT_ID }
        },
        'Automation adopted chat B'
      )
    ).toBe(true)
    rebindRelease.resolve()
    expect(await staleSend).toEqual({ outcome: 'refused', reason: 'agent_not_reachable' })
    expect(
      h.allLinks().find((entry) => entry.externalId === SLACK_THREAD.externalId)?.sessionId
    ).toBe(chatB)
    expect(published).toEqual([])
    expect(h.rig.store.isSessionExplicitlyClosed(SESSION)).toBe(true)

    // 2) R1b: Fresh side-chat start succeeds across host replacement A -> B when B owns the fresh session.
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
    await attachClaudeTab(rigB, nextFreshSession, '019fd532-7c11-7a90-b6de-4e1a2c3d5f77')
    const freshKey = {
      source: 'slack' as const,
      externalId: 'T_TEST:C_TEST:1700000099.000100:U_BOT'
    }
    const freshEntered = Promise.withResolvers<void>()
    const freshRelease = Promise.withResolvers<void>()
    imageHook = async () => {
      freshEntered.resolve()
      await freshRelease.promise
      return []
    }
    const freshStart = h.seam.start(h.host, freshKey, 'd-fresh-swap', {
      agent: 'claude',
      target: { kind: 'bot', botId: BOT_ID },
      prompt: 'Fresh start across swap',
      asker: { ...OWNER_ASKER, text: 'Fresh start across swap' }
    })
    await freshEntered.promise
    h.setChatHost(rigB.host)
    freshRelease.resolve()
    expect((await freshStart).initial).toEqual({ outcome: 'accepted' })
    expect(h.allLinks().find((entry) => entry.externalId === freshKey.externalId)?.sessionId).toBe(
      nextFreshSession
    )
    const freshHistory = await rigB.host.history({ sessionId: nextFreshSession, direction: 'tail' })
    expect(freshHistory.ok).toBe(true)
    if (freshHistory.ok) {
      const texts = freshHistory.page.items.flatMap((item) =>
        item.body.kind === 'message'
          ? item.body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
          : []
      )
      expect(texts.some((text) => text.includes('Fresh start across swap'))).toBe(true)
    }

    // 3) R1b: Fresh side-chat start refuses if a conflicting binding was written concurrently during image fetch.
    nextFreshSession = 'fresh-session-conflict'
    await attachClaudeTab(rigB, nextFreshSession, '019fd532-7c11-7a90-b6de-4e1a2c3d5f66')
    const conflictKey = {
      source: 'slack' as const,
      externalId: 'T_TEST:C_TEST:1700000100.000100:U_BOT'
    }
    const conflictEntered = Promise.withResolvers<void>()
    const conflictRelease = Promise.withResolvers<void>()
    imageHook = async () => {
      conflictEntered.resolve()
      await conflictRelease.promise
      return []
    }
    const conflictStart = h.seam.start(h.host, conflictKey, 'd-fresh-conflict', {
      agent: 'claude',
      target: { kind: 'bot', botId: BOT_ID },
      prompt: 'Conflicted fresh start',
      asker: { ...OWNER_ASKER, text: 'Conflicted fresh start' }
    })
    await conflictEntered.promise
    expect(
      h.seam.adoptRun(
        conflictKey,
        {
          worktreeId: WORKTREE_ID,
          sessionId: chatB,
          agent: 'claude',
          bot: { kind: 'bot', botId: BOT_ID }
        },
        'Conflicting binding'
      )
    ).toBe(true)
    conflictRelease.resolve()
    expect((await conflictStart).initial).toEqual({
      outcome: 'refused',
      reason: 'agent_not_reachable'
    })
    expect(
      h.allLinks().find((entry) => entry.externalId === conflictKey.externalId)?.sessionId
    ).toBe(chatB)
    expect(await journalUserTexts(h.rig)).not.toContain('Stale message for A')
  })
})
