import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { indexAccountUsageObservations } from '#shared/agent-usage/rate-limits/account-usage-observations'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { createAccountSwitchController } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-account-switch-controller'
import { UsageLimitAccountHolds } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-account-hold'
import { UsageLimitColdCuts } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-cold-cuts'
import { runUsageLimitContinueSweep } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-sweep'
import type { UsageLimitSweepDeps } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-host-background'
import type { HostUsageLimitCut } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { StructuredAgentSessionMutationContext } from '../../native-chat/agent-session-wire/operations/structured-agent-session-mutation-context'
import { makeCodexAccounts, makeReading } from './automatic-switch.test-fixture'
import { MANAGED_ACCOUNT_LANES, switchAccountAfterLimit } from './automatic-account-switch'
import type { AutomaticSwitchAdapter } from './automatic-switch-adapter'
import { codexSelectedAccountLacksModel } from './codex-model-catalog'
import { hostSelectionId } from './host-account-mutation-queue'
import { resolveNextHostAccount } from './next-account-resolution'
import * as signIn from './next-account-sign-in'
import { managedSwitchHistory } from './account-refusals'
import { switchTargetHold } from '../../runtime/agent-session/installation/switch-target-hold'
const NOW = Date.UTC(2026, 11, 31, 3, 0, 0)
const HOUR = 60 * 60_000
const ASTRA = 'gpt-6.3-astra'
const LUNA = 'gpt-6-luna'
const VER = '0.99.0'
const tempDirs: string[] = []

afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function makeCodexPool(active = 'a') {
  const root = mkdtempSync(join(tmpdir(), 'orca-codex-models-'))
  tempDirs.push(root)
  const accounts = makeCodexAccounts(root, ['a', 'b', 'c'])
  const homes = new Map(accounts.map((account) => [account.id, account.managedHomePath]))
  const at = NOW - 72 * HOUR
  const settings: GlobalSettings = {
    ...getDefaultSettings(root),
    automaticAccountSwitching: true,
    codexShareHistoryAcrossAccounts: true,
    providerAccountOrder: { codex: ['a', 'b', 'c'] },
    codexManagedAccounts: accounts.map((account) => ({
      ...account,
      createdAt: at,
      lastAuthenticatedAt: at,
      updatedAt: at
    })),
    activeCodexManagedAccountId: active,
    activeCodexManagedAccountIdsByRuntime: {
      host: active,
      wsl: {},
      hostPick: { id: active, by: 'automatic' }
    }
  }
  return { homes, settings }
}

const roomObs = (entries: readonly [string, number, number?][], now = NOW) =>
  indexAccountUsageObservations(
    null,
    entries.map(([id, used, resetMs]) => ({
      accountId: id,
      rateLimits: makeReading('codex', id, {
        weekly: [used, resetMs ?? NOW + 24 * HOUR],
        updatedAt: now
      })
    }))
  )

const catalog = (home: string, slugs: string[], age = HOUR, clientVersion = VER) =>
  writeFileSync(
    join(home, 'models_cache.json'),
    JSON.stringify({
      fetched_at: new Date(NOW - age).toISOString(),
      client_version: clientVersion,
      models: slugs.map((slug) => ({ slug }))
    })
  )

describe('Codex account selection by model', () => {
  const fixture = () => {
    const { homes, settings } = makeCodexPool()
    const a = homes.get('a')!
    const b = homes.get('b')!
    const c = homes.get('c')!
    catalog(a, [LUNA, ASTRA])
    catalog(b, [LUNA], 2 * HOUR)
    catalog(c, [LUNA, ASTRA])
    const pick = (
      models = [ASTRA],
      observations = roomObs([
        ['a', 100],
        ['b', 5],
        ['c', 5]
      ]),
      cooldowns?: Record<string, number>
    ) =>
      resolveNextHostAccount({
        provider: 'codex',
        settings,
        observations,
        cooldowns,
        launchEnv: {},
        activeAccount: { id: 'a', home: a },
        affectedChats: models.map((model) => ({
          accountHome: { variable: 'CODEX_HOME', path: a },
          model
        })),
        skipHistoryCheck: true,
        now: NOW
      })
    return { settings, a, b, c, pick }
  }

  it('skips a fresh miss and tries an old or different-version miss after unknown usage', async () => {
    const { b, pick } = fixture()
    await expect(pick()).resolves.toMatchObject({ candidate: { id: 'c' } })
    const unknownC = roomObs([
      ['a', 100],
      ['b', 5]
    ])
    for (const [age, version] of [
      [48 * HOUR, VER],
      [2 * HOUR, '0.98.0']
    ] as const) {
      catalog(b, [LUNA], age, version)
      await expect(pick([ASTRA], unknownC)).resolves.toMatchObject({ candidate: { id: 'c' } })
      await expect(pick([ASTRA], unknownC, { 'v1:m:c:all': NOW + HOUR })).resolves.toMatchObject({
        candidate: { id: 'b' }
      })
    }
  })

  it('keeps unknown lists eligible and waits when every destination has a fresh miss', async () => {
    const { settings, b, c, pick } = fixture()
    settings.codexManagedAccounts[1]!.lastAuthenticatedAt = NOW - HOUR
    await expect(pick()).resolves.toMatchObject({ candidate: { id: 'b' } })
    settings.codexManagedAccounts[1]!.lastAuthenticatedAt = NOW - 72 * HOUR
    catalog(b, [])
    await expect(pick()).resolves.toMatchObject({ candidate: { id: 'b' } })
    writeFileSync(join(b, 'models_cache.json'), '{broken json')
    await expect(pick()).resolves.toMatchObject({ candidate: { id: 'b' } })
    catalog(b, [LUNA])
    await expect(pick(['unknown-alias'])).resolves.toMatchObject({ candidate: { id: 'b' } })
    catalog(c, [LUNA])
    await expect(pick()).resolves.toMatchObject({ reason: 'no-other-account' })
  })

  it('checks login once per candidate and skips login when there is no destination', async () => {
    const { settings, pick } = fixture()
    const login = vi.spyOn(signIn, 'hasCodexSubscription')
    await expect(pick([])).resolves.toMatchObject({ candidate: { id: 'b' } })
    expect(login).toHaveBeenCalledTimes(1)
    login.mockClear()
    await expect(pick()).resolves.toMatchObject({ candidate: { id: 'c' } })
    expect(login).toHaveBeenCalledTimes(1)
    login.mockClear()
    login.mockImplementation(async (account) => account.id !== 'c')
    await expect(pick([LUNA, ASTRA])).resolves.toMatchObject({ candidate: { id: 'b' } })
    expect(login.mock.calls.map(([account]) => account.id)).toEqual(['c', 'b'])
    login.mockClear()
    settings.codexManagedAccounts.splice(1)
    await expect(pick()).resolves.toMatchObject({ reason: 'no-other-account' })
    expect(login).not.toHaveBeenCalled()
  })

  it('holds the big model after a small-model switch only for an automatic pick', async () => {
    const { settings, a, pick } = fixture()
    await expect(pick([LUNA])).resolves.toMatchObject({ candidate: { id: 'b' } })
    settings.activeCodexManagedAccountId = 'b'
    settings.activeCodexManagedAccountIdsByRuntime = {
      host: 'b',
      wsl: {},
      hostPick: { id: 'b', by: 'automatic' }
    }
    const hold = () => codexSelectedAccountLacksModel(settings, 'b', ASTRA, { home: a }, NOW)
    await expect(hold()).resolves.toBe(true)
    settings.activeCodexManagedAccountIdsByRuntime.hostPick!.by = 'person'
    await expect(hold()).resolves.toBe(false)
    settings.activeCodexManagedAccountIdsByRuntime.hostPick!.by = 'automatic'
    settings.automaticAccountSwitching = false
    await expect(hold()).resolves.toBe(false)
  })

  it('when A is at limit (3h), B is selected without model, and C resets earlier (1h), shows no-other-account and continues on C once C resets', async () => {
    let now = NOW
    const { homes, settings: initial } = makeCodexPool('b')
    let settings: GlobalSettings = {
      ...initial,
      accountCooldowns: { codex: { 'v1:m:a:all': NOW + 3 * HOUR, 'v1:m:c:all': NOW + HOUR } }
    }
    catalog(homes.get('a')!, [LUNA, ASTRA])
    catalog(homes.get('b')!, [LUNA])
    catalog(homes.get('c')!, [LUNA, ASTRA])

    const getSettings = () => settings
    const updateSettings = (p: Partial<GlobalSettings>) => {
      settings = { ...settings, ...p }
    }
    let obsRev = 1
    const usage = {
      cachedAccountUsage: () =>
        roomObs(
          [
            ['a', 100, NOW + 3 * HOUR],
            ['b', 5],
            ['c', now < NOW + HOUR ? 100 : 5, NOW + HOUR]
          ],
          now
        ),
      cachedUsageRevision: () => obsRev,
      cachedAntigravityAccounts: () => []
    }
    const hostAccount = () => hostSelectionId('codex', getSettings())
    const hostHome = async () => ({
      variable: 'CODEX_HOME' as const,
      path: homes.get(hostAccount()!)!
    })
    const chatId = 'astra-chat'
    const accountHome = { variable: 'CODEX_HOME' as const, path: homes.get('a')! }
    const record = agentSessionRecordFixture({
      sessionId: chatId,
      provider: 'codex',
      accountHome,
      launchedAccount: {
        fence: 1,
        accountId: 'a',
        route: 'managed',
        accountHome
      },
      options: { model: ASTRA }
    })
    const cut: HostUsageLimitCut = {
      turnItemId: 'turn-1',
      chain: 0,
      fence: 1,
      turnEndedAt: NOW - 1000,
      resetsAt: NOW + 3 * HOUR
    }
    const notes: string[] = []
    const sends: string[] = []
    const adapter: AutomaticSwitchAdapter = {
      provider: 'codex',
      label: 'Codex',
      ...managedSwitchHistory('codex', getSettings, () => usage),
      idle: () => true,
      stateKey: () => String(obsRev),
      targetHold: switchTargetHold('codex', getSettings, () => usage, hostAccount),
      modelHold: (account, model, source, t, cache) =>
        codexSelectedAccountLacksModel(
          getSettings(),
          account ?? hostAccount(),
          model,
          source,
          t,
          cache
        ),
      switch: (req) =>
        switchAccountAfterLimit(
          { ...req, provider: 'codex' },
          {
            lane: MANAGED_ACCOUNT_LANES.codex,
            settings: getSettings,
            saveState: updateSettings,
            rateLimits: usage,
            launchEnv: () => ({}),
            launchHome: hostHome,
            hostLaunchHome: hostHome,
            transcript: async () => undefined,
            canPrepare: () => true,
            now: () => now,
            select: async (nextId, beforeCommit) => {
              beforeCommit(() => true)
              updateSettings({
                activeCodexManagedAccountId: nextId,
                activeCodexManagedAccountIdsByRuntime: {
                  host: nextId,
                  wsl: {},
                  hostPick: { id: nextId, by: 'automatic' }
                }
              })
              return { activeAccountId: nextId }
            }
          }
        )
    }
    const conversation = async () => ({
      journal: {
        appendItem: async (_k: unknown, body: { text?: string }) => {
          if (body.text) {
            notes.push(body.text)
          }
        }
      }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sweep fixture supplies only the host fields used by holds and switch controller.
    const host = {
      store: {
        hostId: record.location.executionHostId,
        getRecord: (id: string) => (id === chatId ? record : null),
        getConversation: () => ({ currentFence: 1 }),
        isSessionTabVisible: () => true,
        isSessionInBackground: () => false,
        listVisibleSessionIds: () => [chatId],
        listBackgroundSessionIds: () => []
      },
      logger: { warn: () => {} },
      launchAccountHome: hostHome,
      conversation,
      usageLimitAutoContinue: {
        isEnabled: () => true,
        isAccountSwitchingEnabled: () => true,
        isWorkspaceAsleep: () => false,
        accountWitness: () => `${hostAccount()}:${obsRev}`,
        automaticSwitchAdapters: new Map([['codex', adapter]]),
        accountUsage: async (_p: string, home: { path?: string }) => {
          const id = [...homes.entries()].find(([, p]) => p === home.path)?.[0] ?? 'b'
          return {
            scope: home.path ?? '',
            account: {
              key: id,
              read: () =>
                usage.cachedAccountUsage().get(`host::${id}`) ??
                makeReading('codex', id, { weekly: [5, NOW + 24 * HOUR], updatedAt: now }),
              refresh: () => false
            }
          }
        }
      }
    } as unknown as UsageLimitSweepDeps['host'] & StructuredAgentSessionMutationContext['deps']
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: controller fixture supplies only the deps, clock, and serialize hooks read in this test.
    const controllerCtx = {
      deps: host,
      now: () => now,
      sessions: new Set([chatId]),
      childWorkOpen: () => false,
      serialize: <T>(_id: string, run: () => Promise<T>) => run(),
      acquireAborts: { begin: () => ({ signal: new AbortController().signal, end: () => {} }) }
    } as unknown as StructuredAgentSessionMutationContext
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: note writer only reads deps.store and conversation.
    const noteHost = { deps: host, conversation } as unknown as Parameters<
      typeof createAccountSwitchController
    >[1]
    const controller = createAccountSwitchController(
      controllerCtx,
      noteHost,
      async () => cut,
      () => {}
    )
    const holds = new UsageLimitAccountHolds(undefined, controller.isMoved)
    const sessions = new Map([[chatId, record]])
    const cold = new UsageLimitColdCuts({
      sessions,
      readLoadedCut: async () => cut,
      readSavedCut: async () => null,
      logger: host.logger,
      now: () => now,
      switchReset: (id, c) => holds.withSwitchReset(id, c)
    })
    const attempts = new Map()
    const restarts = new Map()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: send stub only records the active account and returns an ok result.
    const sendOk = { ok: true } as Awaited<ReturnType<UsageLimitSweepDeps['send']>>
    const sweepDeps: UsageLimitSweepDeps = {
      host,
      sessions,
      accountSwitch: controller,
      readLoadedCut: async () => cut,
      readSavedCut: async () => null,
      now: () => now,
      publish: () => {},
      serialize: (_id, run) => run(),
      send: async () => {
        sends.push(hostAccount()!)
        return sendOk
      }
    }
    const sweep = () =>
      runUsageLimitContinueSweep({
        deps: sweepDeps,
        holds,
        cold,
        attempts,
        restarts,
        candidates: [chatId],
        activeCut: (_id, r) => r,
        noteLimitedCut: () => {},
        continuable: () => true,
        eligible: (_id, c): c is HostUsageLimitCut & { resetsAt: number; turnEndedAt: number } =>
          c.resetsAt !== undefined && c.turnEndedAt !== undefined,
        publishScheduled: async () => {}
      })

    await sweep()
    expect(hostAccount()).toBe('b')
    expect(sends).toEqual([])
    expect(notes.at(-1)).toContain("couldn't find another saved Codex account")
    expect(notes.at(-1)).not.toContain('All saved Codex accounts are out of usage')

    now = NOW + HOUR + 1000
    obsRev += 1
    await sweep()
    expect(hostAccount()).toBe('c')
    await sweep()
    expect(sends).toEqual(['c'])
  })
})
