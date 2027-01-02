import { SelectedAccountChats } from './structured-agent-session-usage-limit-selected'
import { deriveAccountQuotaDemand } from '#shared/agent-accounts/next-account-in-order'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import {
  sendUsageLimitContinue,
  type UsageLimitContinueSendCut
} from './structured-agent-session-usage-limit-send'
import { expect, it } from 'vitest'
import { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import { agentSessionRecordFixture } from '../../testing/agent-session-record-test-fixture'
import {
  HIT,
  NEXT,
  ENDED,
  SWITCHED,
  CUT,
  reading
} from './structured-agent-session-usage-limit-account-hold.test-fixture'

it('targets the selected account only for a moved cut with a current witness', async () => {
  const admitted: [string, string | null | undefined][] = []
  let scheduled = false
  const holds = new UsageLimitAccountHolds(async () => scheduled)
  let witness = 'c'
  type Mode = 'move' | 'stale' | 'changed' | 'missing' | 'reset' | 'legacy' | 'antigravity'
  const run = async (id: string, mode: Mode, selectedAccount?: string) => {
    let current = true
    const provider = mode === 'antigravity' || selectedAccount ? 'antigravity' : 'codex'
    const home = {
      variable: provider === 'antigravity' ? 'GEMINI_HOME' : HIT.variable,
      path: `/homes/${id}`
    }
    const record = agentSessionRecordFixture({
      sessionId: id,
      provider,
      providerHandleChain:
        provider === 'antigravity'
          ? [
              {
                linkId: id,
                origin: 'created',
                mintedAtFence: 3,
                observedAt: ENDED,
                handle: {
                  agent: provider,
                  transport: 'acp',
                  nativeId: id,
                  resumeCursor: JSON.stringify({ v: 1, auth: 'agy-login', model: 'gemini-2.5-pro' })
                }
              }
            ]
          : [],
      accountHome: home,
      launchedAccount: { fence: 3, accountId: id, route: 'managed', accountHome: home }
    })
    const raw = {
      ...CUT,
      chain: 0,
      turnEndedAt: ENDED,
      ...(mode === 'reset' ? { resetsAt: SWITCHED } : {})
    }
    const launch = mode === 'reset' ? home : { ...NEXT, variable: home.variable }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this send reads only the host record, witness and usage scope.
    const host = {
      store: {
        getRecord: () => record,
        hostId: record.location.executionHostId,
        listVisibleSessionIds: () => [id],
        listBackgroundSessionIds: () => [],
        isSessionTabVisible: () => true
      },
      logger: {
        warn: (message: string) => {
          throw new Error(message)
        }
      },
      adapter: { usageLimitWork: () => ({ command: false, schedule: scheduled }) },
      launchAccountHome: async () => launch,
      usageLimitAutoContinue: {
        isWorkspaceAsleep: () => false,
        accountWitness: () => witness,
        launchAccountId: () => selectedAccount,
        accountUsage: async () => ({
          scope: launch.path,
          account: {
            key: launch.path,
            read: () => reading({ usedPercent: 5, resetsAt: SWITCHED + 3600000 }),
            refresh: () => true
          }
        })
      }
    } as unknown as UsageLimitContinueDeps['host']
    await holds.attribute(id, host, raw, SWITCHED)
    const deps: UsageLimitContinueDeps = {
      host,
      sessions: new Map([[id, record]]),
      readLoadedCut: async () => raw,
      readSavedCut: async () => null,
      now: () => SWITCHED + 20000,
      publish: () => {},
      serialize: (_, run) => run(),
      moveTarget:
        mode === 'legacy'
          ? undefined
          : ({ binding }) => {
              if (mode === 'missing') {
                return { kind: 'wait' }
              }
              return {
                kind: 'move',
                target: { accountId: 'c', current: () => current && binding.witness === witness }
              }
            },
      send: async (params) => {
        if (mode === 'stale') {
          current = false
        } else if (mode === 'changed') {
          witness = 'd'
        }
        await params.beforeRun?.()
        admitted.push([params.envelope.sessionId, params.targetAccount?.accountId])
        const clientMessageId = params.envelope.clientOperationId
        return {
          ok: true,
          replayed: false,
          fence: 1,
          cursor: { epoch: 'fixture', sequence: 1 },
          value: {
            clientMessageId,
            queued: { messageId: clientMessageId, position: 1, state: 'waiting' }
          }
        }
      }
    }
    const cold = new UsageLimitColdCuts({
      ...deps,
      logger: host.logger,
      switchReset: holds.withSwitchReset
    })
    const cut = holds.withSwitchReset(id, raw)
    expect(cut.resetsAt).toBe(SWITCHED)
    if (mode === 'antigravity') {
      const selected = new SelectedAccountChats({
        deps,
        holds,
        cold,
        attempts: new Map(),
        available: () => true,
        activeCut: (_, c) => c,
        tick: async () => {}
      })
      await selected.enqueue({
        provider,
        switchedAt: SWITCHED,
        current: () => true,
        usable: (_, model, group) =>
          deriveAccountQuotaDemand({ provider, model, group }).scope === 'gemini'
      })
      const pending = selected.take(id, cut)
      expect(pending).toBeDefined()
      await pending?.send()
      return
    }
    await sendUsageLimitContinue({
      deps,
      holds,
      cold,
      id,
      attempts: new Map(),
      cut: { ...cut, resetsAt: SWITCHED },
      eligible: (_, c): c is UsageLimitContinueSendCut => c.resetsAt === SWITCHED
    })
  }
  await run('a', 'move')
  await run('b', 'stale')
  await run('missing', 'missing')
  await run('changed', 'changed')
  await run('other', 'antigravity')
  holds.beginPass()
  await run('legacy', 'legacy')
  holds.beginPass()
  witness = 'reset'
  await run('reset', 'reset')
  // A manual pick while the timer is running must not let reset delivery retire its agent.
  holds.beginPass()
  witness = 'manual'
  scheduled = true
  await run('timer', 'reset', 'B')
  expect(admitted.some(([id]) => id === 'timer')).toBe(false)
  scheduled = false
  holds.beginPass()
  await run('timer', 'reset', 'B')
  expect(admitted).toEqual([
    ['a', 'c'],
    ['other', undefined],
    ['legacy', undefined],
    ['reset', undefined],
    ['timer', undefined]
  ])
})

it('knows a picked saved account is full from another chat it refused', async () => {
  const holds = new UsageLimitAccountHolds()
  const home = { variable: 'GEMINI_HOME' as const, path: '/homes/shared' }
  const attribute = async (id: string, account: string, resetsAt: number) => {
    const record = agentSessionRecordFixture({
      sessionId: id,
      provider: 'antigravity',
      accountHome: home,
      launchedAccount: { fence: 3, accountId: account, route: 'managed', accountHome: home }
    })
    const cut = { ...CUT, chain: 0, resetsAt }
    const host = {
      store: { getRecord: () => record },
      launchAccountHome: async () => home,
      usageLimitAutoContinue: {
        isEnabled: () => true,
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {},
        launchAccountId: () => 'b',
        pickedAccount: () => ({ room: false })
      }
    }
    await holds.attribute(id, host, cut, SWITCHED)
    return holds.movedWithoutRoom(id, cut, SWITCHED)
  }
  await attribute('refused-on-b', 'b', SWITCHED + 5 * 3_600_000)
  expect(await attribute('waiting-on-a', 'a', SWITCHED + 2 * 3_600_000)).toMatchObject({
    spent: true
  })
})

it('shows room again for a picked Antigravity account after it was full', async () => {
  const holds = new UsageLimitAccountHolds()
  const home = { variable: 'GEMINI_HOME' as const, path: '/homes/shared' }
  const record = agentSessionRecordFixture({
    sessionId: 'waiting-on-a',
    provider: 'antigravity',
    accountHome: home,
    launchedAccount: { fence: 3, accountId: 'a', route: 'managed', accountHome: home }
  })
  const cut = { ...CUT, chain: 0, resetsAt: SWITCHED + 2 * 3_600_000 }
  let heldUntil: number | undefined = SWITCHED + 3_600_000
  let room = false
  const host = {
    store: { getRecord: () => record },
    launchAccountHome: async () => home,
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      launchAccountId: () => 'b',
      pickedAccount: () => ({ room }),
      automaticSwitchAdapters: new Map([
        [
          'antigravity',
          {
            provider: 'antigravity',
            label: 'Antigravity',
            after: () => 0,
            idle: () => true,
            stateKey: () => 'b',
            switch: async () => undefined,
            targetHold: (_account: string, _demand: unknown, now: number) =>
              heldUntil && heldUntil > now ? heldUntil : undefined
          }
        ]
      ])
    }
  }
  await holds.attribute('waiting-on-a', host, cut, SWITCHED)
  expect(holds.movedWithoutRoom('waiting-on-a', cut, SWITCHED)).toMatchObject({ spent: true })
  heldUntil = undefined
  room = true
  expect(holds.movedWithoutRoom('waiting-on-a', cut, SWITCHED + 60_000)).toBeUndefined()
})
