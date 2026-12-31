import {
  isNativeChatUsageLimitContinue,
  latestNativeChatUsageLimitCut
} from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { join } from 'node:path'
import * as readiness from '../delivery/structured-agent-session-input-readiness'
import { expect, it, vi } from 'vitest'
import { rig, setup } from './structured-agent-session-manual-account-move.test-fixture'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as id
} from './testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from './testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from './testing/structured-agent-session-usage-limited-turn.test-fixture'
import { reading } from '../recovery/structured-agent-session-usage-limit-account-hold.test-fixture'

it.each(['renewed', 'unchanged', 'unstable', 'quit', 4, 5, 6, 7] as const)(
  'honors the destination and the retry budget for %s',
  async (changeAt) => {
    const command = typeof changeAt === 'number' || changeAt === 'quit'
    const renewed = changeAt === 'renewed'
    let clock = NOW
    let selected = 'a'
    await setup({
      now: () => clock,
      selected: () => selected,
      beforeAttach: (host, root) => {
        host.deps.launchAccountHome = async () => ({
          variable: 'CODEX_HOME',
          path: join(root, selected)
        })
      },
      usageLimitAutoContinue: {
        isEnabled: () => true,
        isAutomaticAccountSwitchingOn: () => command,
        isAccountSwitchingEnabled: () => command,
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {},
        launchAccountId: () => selected,
        automaticSwitchAdapters: renewed
          ? new Map([
              [
                'codex',
                {
                  provider: 'codex',
                  label: 'Codex',
                  after: () => Infinity,
                  idle: () => true,
                  stateKey: () => '',
                  switch: async () => undefined,
                  isRenewed: (account) => account === 'a'
                }
              ]
            ])
          : undefined,
        accountWitness: () => selected,
        accountUsage: async () => ({
          scope: selected,
          account: {
            key: selected,
            read: () => ({
              ...reading({ usedPercent: 5, resetsAt: NOW + 9000000 }),
              updatedAt: clock
            }),
            refresh: () => true
          }
        })
      }
    })
    const { host, store } = rig
    await rig.settleAccepted(await rig.workingSend(), 'one')
    await store.setSessionTabVisibility(id, true)
    const resetsAt = NOW + 3600000
    await appendUsageLimitedTurn(rig.journal(), { fence: 1, resetsAt, at: NOW + 1 })
    const child = host.collaboratorsForTests().sessions.get(id)?.child
    if (renewed || command) {
      host.publishChildWorkEvidence(id, [
        {
          type: 'live',
          observedAt: NOW,
          child: {
            handle: { idKind: 'task_id', id: 'background' },
            kind: command ? 'command' : 'agent',
            residency: 'background',
            state: 'working',
            stoppable: true
          }
        }
      ])
      expect(host.hasChildWorkOpen(id)).toBe(true)
    }
    if (!renewed) {
      selected = 'c'
    }
    let checks = 0
    host.usageLimitContinue['deps'].moveTarget = ({ record, cut, binding }) => {
      expect(record.sessionId).toBe(id)
      expect(cut.resetsAt).toBe(resetsAt)
      if (changeAt === 'unchanged') {
        return { kind: 'unchanged' }
      }
      let remaining = 5
      return {
        kind: 'move',
        target: {
          accountId: selected,
          current: () => {
            if (changeAt === 'unstable') {
              return remaining-- > 0
            }
            if (++checks === changeAt) {
              selected = 'd'
            }
            return selected === binding.witness
          }
        }
      }
    }
    const pass = async () => {
      clock += 60000
      await host.usageLimitContinue.tick()
      if (command && host.collaboratorsForTests().sessions.get(id)?.child !== child) {
        host.publishChildWorkEvidence(id, [{ type: 'session-ended', observedAt: clock }])
      }
    }
    if (changeAt === 'quit') {
      let ended: Promise<void> | undefined
      let messageId = ''
      const check = readiness.assertStructuredAgentSessionInputReady
      const { acquireAborts } = host.collaboratorsForTests().runtimeState
      const spy = vi
        .spyOn(readiness, 'assertStructuredAgentSessionInputReady')
        .mockImplementation(async (input) => {
          const selection = input.session.restartSelection
          if (
            !selection ||
            !('targetAccount' in selection) ||
            selection.messageId !== input.next.clientMessageId
          ) {
            return check(input)
          }
          expect(input.next.origin).toBe('host')
          messageId = selection.messageId
          selected = 'd'
          try {
            await check(input)
          } catch (error) {
            ended = host.flushAllStreamedEvents()
            await eventually(() => expect(acquireAborts.quitting).toBe(true))
            throw error
          }
        })
      try {
        await eventually(async () => {
          if (!ended) {
            await pass()
          }
          expect(ended).toBeDefined()
        })
        await ended
      } finally {
        spy.mockRestore()
      }
      await rig.crashRestartHostFromDisk()
      expect(await rig.submission(messageId)).toMatchObject({
        dispatchState: 'rejected',
        reason: 'This message was not delivered.',
        rejection: {
          kind: 'notDelivered',
          neverReachedAgent: true,
          refusal: { details: { reason: 'continuationSuperseded' } }
        }
      })
      expect(await rig.journal().reads.usageLimitSweepCut()).toMatchObject({
        retryStoppedCommands: true
      })
      expect(await rig.drafts()).toHaveLength(0)
      expect(rig.dispatch).toHaveBeenCalledTimes(1)
      return
    }
    if (changeAt === 'unstable') {
      const starts: number[] = []
      for (let passNumber = 1; passNumber <= 40; passNumber++) {
        await pass()
        await eventually(async () => {
          expect(await host.readUsageLimitContinue(id)).toBeDefined()
        })
        if (rig.starts.mock.calls.length > starts.length + 1) {
          starts.push(passNumber)
          const history = await host.history({ sessionId: id, direction: 'tail' })
          if (!history.ok) {
            throw new Error('history refused')
          }
          const { page } = history
          expect(latestNativeChatUsageLimitCut(page.items, page.submissions)).toMatchObject({
            resetsAt
          })
          expect(await host.readUsageLimitContinue(id)).toMatchObject({
            state: starts.length < 5 ? 'scheduled' : 'failed'
          })
        }
      }
      expect(starts).toHaveLength(5)
      expect(starts.map((at) => at - starts[0])).toEqual([0, 1, 3, 7, 15])
      expect(rig.dispatch).toHaveBeenCalledTimes(1)
      expect(await host.readUsageLimitContinue(id)).toMatchObject({ state: 'failed' })
      return
    }
    await eventually(async () => {
      await pass()
      expect(rig.dispatch).toHaveBeenCalledTimes(2)
    })
    if (command) {
      expect(rig.dispatch.mock.calls[1][0].body.blocks).toEqual([
        { type: 'text', text: expect.stringContaining('Your background commands were stopped') }
      ])
    }
    if (renewed) {
      expect(checks).toBe(0)
      expect(host.collaboratorsForTests().sessions.get(id)?.child).toBe(child)
      expect(host.hasChildWorkOpen(id)).toBe(true)
    }
    expect(store.requireWritableRecord(id).launchedAccount?.accountId).toBe(
      renewed ? 'a' : changeAt === 'unchanged' ? 'c' : 'd'
    )
    await rig.settleAccepted(rig.dispatch.mock.calls[1][0].clientMessageId, 'continued')
    await pass()
    await pass()
    expect(rig.dispatch).toHaveBeenCalledTimes(2)
  },
  15000
)

it.each(['command', 'owed wake-up', 'no account'] as const)(
  'interrupts a command only for an available automatic move (%s)',
  async (scenario) => {
    let selected = 'a'
    let clock = NOW
    await setup({
      now: () => clock,
      selected: () => selected,
      beforeAttach: (host, root) => {
        host.deps.launchAccountHome = async () => ({
          variable: 'CODEX_HOME',
          path: join(root, selected)
        })
      },
      usageLimitAutoContinue: {
        isEnabled: () => true,
        isAccountSwitchingEnabled: () => true,
        isAutomaticAccountSwitchingOn: () => true,
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {},
        launchAccountId: () => selected,
        accountWitness: () => selected,
        automaticSwitchAdapters: new Map([
          [
            'codex',
            {
              provider: 'codex',
              label: 'Codex',
              after: () => NOW,
              idle: () => true,
              stateKey: () => selected,
              switch: async ({ cuts, commitAtCut }) => {
                if (scenario === 'no account') {
                  return undefined
                }
                return commitAtCut(cuts[0], async () => {
                  selected = 'b'
                  return { ...cuts[0], movedTo: selected }
                })
              }
            }
          ]
        ])
      }
    })
    const { host, store } = rig
    await rig.settleAccepted(await rig.workingSend(), 'one')
    await store.setSessionTabVisibility(id, true)
    const child = host.collaboratorsForTests().sessions.get(id)?.child
    host.publishChildWorkEvidence(id, [
      {
        type: 'live',
        observedAt: NOW,
        child: {
          handle: { idKind: 'task_id', id: 'background' },
          kind: 'command',
          residency: 'background',
          state: 'working',
          stoppable: true
        }
      }
    ])
    if (scenario === 'owed wake-up') {
      host.publishChildWorkEvidence(id, [], undefined, { owedTo: new Set(['finished']) })
    }
    // The limited turn starts a background pass at once, so everything it reads must be set by now.
    clock += 1000
    await appendUsageLimitedTurn(rig.journal(), { fence: 1, resetsAt: NOW + 3600000, at: NOW + 1 })
    await host.usageLimitContinue.tick()
    const verdict = host.usageLimitContinue.awaitLimitSwitch(id, turnItemId)
    if (scenario !== 'command') {
      if (scenario === 'owed wake-up') {
        await eventually(() => expect(selected).toBe('b'))
        const { turnItemId } = (await rig.journal().reads.usageLimitCut())!
        clock += 1000
        await host.usageLimitContinue.tick()
        expect(await Promise.race([verdict, 'pending'])).toBe('pending')
      }
      expect(await rig.journal().reads.pendingSubmissions()).toEqual([])
      expect(host.collaboratorsForTests().sessions.get(id)?.child).toBe(child)
      expect(host.hasChildWorkOpen(id)).toBe(true)
      if (scenario === 'no account') {
        return
      }
      host.publishChildWorkEvidence(id, [], undefined, {})
    }
    await eventually(async () => {
      if (scenario === 'owed wake-up') {
        clock += 16_000
        await host.usageLimitContinue.tick()
      }
      expect(store.requireWritableRecord(id).launchedAccount?.accountId).toBe('b')
      expect(rig.dispatch.mock.calls[1]?.[0].sessionId).toBe(id)
    })
    expect(await verdict).toBe('moved')
    const { body } = rig.dispatch.mock.calls[1][0]
    expect(body.blocks).toEqual([
      {
        type: 'text',
        text: 'Continue where you left off. Retry with the same models you were using, including for subagents. Your background commands were stopped, so restart any you still need.'
      }
    ])
    expect(isNativeChatUsageLimitContinue(body)).toBe(true)
  }
)
