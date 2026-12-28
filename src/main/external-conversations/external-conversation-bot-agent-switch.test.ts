import { afterEach, describe, expect, it } from 'vitest'
import { HOST_TEST_SESSION as SESSION } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  appendAssistantReply,
  createAgentSwitchHarness,
  dispatchedText,
  listDividers,
  settleInitialTurn,
  SLACK_THREAD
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
})
