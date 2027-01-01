import { usageLimitAccountSources } from '../../../runtime/agent-session/installation/usage-limit-account-usage'
import { structuredAgentSettingsEnv } from '../../../runtime/agent-session/environment/structured-agent-launch-env'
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

it.each([
  ['base', 'copy'],
  ['copy', 'base']
])('keeps separate Claude account homes in one pass for %s then %s', async (first, second) => {
  const holds = new UsageLimitAccountHolds()
  const chat = (sessionId: string, path: string, agentCopy?: string) => {
    const accountHome = { variable: 'CLAUDE_CONFIG_DIR', path }
    return agentSessionRecordFixture({
      sessionId,
      agentCopy,
      accountHome,
      launchedAccount: { fence: CUT.fence, route: 'system', accountHome }
    })
  }
  const base = chat('base', '/homes/.claude')
  const copy = chat('copy', '/homes/.claude-work', 'claude.work')
  const cut = { ...CUT, chain: 0, resetsAt: SWITCHED + 3600000 }
  holds.beginPass(SWITCHED)
  for (const id of [first, second]) {
    const record = id === 'base' ? base : copy
    await holds.attribute(
      id,
      {
        store: { getRecord: () => record },
        launchAccountHome: async (current) => current.accountHome
      },
      { ...cut, launchAccount: record.launchedAccount },
      SWITCHED
    )
    expect(holds.movesAccount(id, cut)).toBe(false)
    expect(holds.movedAndDue(id, cut, SWITCHED)).toBe(false)
  }
})

it.each([
  ['base', 'copy'],
  ['copy', 'base']
])('isolates Claude subscription usage in a shared home for %s then %s', async (first, second) => {
  const holds = new UsageLimitAccountHolds()
  const source = { home: '/homes/.claude', provenance: 'fixture' }
  const settings = {
    agentCopies: [
      {
        id: 'claude.work',
        name: 'Work',
        agent: 'claude' as const,
        env: { ANTHROPIC_BASE_URL: 'https://gateway.example' }
      }
    ]
  }
  const usageLimitAutoContinue = {
    isEnabled: () => true,
    isWorkspaceAsleep: () => false,
    subscribe: () => () => {},
    ...usageLimitAccountSources({
      rateLimits: () => ({
        usageReadingAccount: () => source,
        usageReading: () => ({
          ...reading({ usedPercent: 100, resetsAt: SWITCHED + 3600000 }),
          provider: 'claude'
        }),
        requestUsageReading: () => false
      }),
      settings: () => settings,
      shellEnvironment: async () => ({}),
      shellEnvironmentRevision: () => 1,
      claudeLaunchEnv: (value) => structuredAgentSettingsEnv('claude', value),
      processEnvironment: {}
    })
  }
  holds.beginPass(SWITCHED)
  for (const id of [first, second]) {
    const record = agentSessionRecordFixture({
      sessionId: id,
      agentCopy: id === 'copy' ? 'claude.work' : undefined,
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: source.home }
    })
    await holds.attribute(
      id,
      { store: { getRecord: () => record }, usageLimitAutoContinue },
      CUT,
      SWITCHED
    )
  }
  expect(holds.readsSpent('base', SWITCHED)).toBe(true)
  expect(holds.readsSpent('copy', SWITCHED)).toBe(false)
})
