import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import { homedir } from 'node:os'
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
import { hostSelectionId } from './host-account-mutation-queue'
import { resolveNextHostAccount } from './next-account-resolution'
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

function makeCodexPool(ids = ['a', 'b', 'c']) {
  const root = mkdtempSync(join(homedir(), '.cache', 'orca-codex-models-'))
  tempDirs.push(root)
  const accounts = makeCodexAccounts(root, ids)
  const homes = new Map(accounts.map((account) => [account.id, account.managedHomePath]))
  const at = NOW - 72 * HOUR
  const settings: GlobalSettings = {
    ...getDefaultSettings(root),
    automaticAccountSwitching: true,
    codexShareHistoryAcrossAccounts: true,
    providerAccountOrder: { codex: ids },
    codexManagedAccounts: accounts.map((account) => ({
      ...account,
      createdAt: at,
      lastAuthenticatedAt: at,
      updatedAt: at
    })),
    activeCodexManagedAccountId: ids[0],
    activeCodexManagedAccountIdsByRuntime: {
      host: ids[0],
      wsl: {},
      hostPick: { id: ids[0], by: 'automatic' }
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

  it('uses fresh catalogs without regard to case and keeps stale misses eligible', async () => {
    const { b, pick } = fixture()
    await expect(pick([ASTRA.toUpperCase()])).resolves.toMatchObject({ candidate: { id: 'c' } })
    catalog(b, [LUNA], 48 * HOUR)
    await expect(pick([ASTRA], undefined, { 'v1:m:c:all': NOW + HOUR })).resolves.toMatchObject({
      candidate: { id: 'b' }
    })
  })

  it('ignores lists from before sign-in and lists with malformed entries', async () => {
    const { settings, a, b, c, pick } = fixture()
    settings.codexManagedAccounts[0]!.lastAuthenticatedAt = NOW - HOUR
    catalog(c, [LUNA])
    await expect(pick()).resolves.toMatchObject({ candidate: { id: 'b' } })
    catalog(a, [LUNA, ASTRA], HOUR / 2)
    catalog(b, [LUNA, ' '])
    await expect(pick()).resolves.toMatchObject({ candidate: { id: 'b' } })
  })

  it.each([
    [2, 1],
    [2, 50],
    [20, 1],
    [20, 50],
    [3, 2]
  ])('recovers with %i accounts and %i stopped chats', async (count, chats) => {
    const simultaneous = count === 3
    let now = NOW
    const ids = ['a', 'b', ...Array.from({ length: count - 2 }, (_, i) => `extra-${i}`)]
    const { homes, settings: initial } = makeCodexPool(ids)
    let settings = initial
    const destination = ids[2]!
    for (const [id, home] of homes) {
      catalog(
        home,
        id === 'a' ? [ASTRA, LUNA] : id === destination && simultaneous ? [ASTRA] : [LUNA]
      )
    }
    const read = vi.spyOn(fs, 'readFile')
    const reads = () =>
      read.mock.calls
        .map(([path]) => String(path))
        .filter((path) => path.endsWith('models_cache.json'))
    const getSettings = () => settings
    const updateSettings = (p: Partial<GlobalSettings>) => {
      settings = { ...settings, ...p }
    }
    let obsRev = 1
    const usage = {
      cachedAccountUsage: () =>
        roomObs(
          ids.map((id) => [id, id === 'a' && now < NOW + HOUR ? 100 : 5, NOW + HOUR]),
          now
        ),
      cachedUsageRevision: () => obsRev,
      cachedAntigravityAccounts: () => []
    }
    const hostAccount = () => hostSelectionId('codex', getSettings())!
    const hostHome = async () => ({
      variable: 'CODEX_HOME' as const,
      path: homes.get(hostAccount())!
    })
    const accountHome = { variable: 'CODEX_HOME' as const, path: homes.get('a')! }
    const records = Array.from({ length: chats }, (_, i) =>
      agentSessionRecordFixture({
        sessionId: `chat-${i}`,
        provider: 'codex',
        accountHome,
        launchedAccount: { fence: 1, accountId: 'a', route: 'managed', accountHome },
        options: { model: simultaneous && i === 1 ? LUNA : ASTRA }
      })
    )
    const sessions = new Map(records.map((record) => [record.sessionId, record]))
    const candidates = [...sessions.keys()]
    const cut: HostUsageLimitCut = {
      turnItemId: 'turn-1',
      chain: 0,
      fence: 1,
      turnEndedAt: NOW - 1000,
      resetsAt: NOW + HOUR
    }
    const sends: string[] = []
    const adapter: AutomaticSwitchAdapter = {
      provider: 'codex',
      label: 'Codex',
      ...managedSwitchHistory('codex', getSettings, () => usage),
      idle: () => true,
      stateKey: () => String(obsRev),
      targetHold: switchTargetHold('codex', getSettings, () => usage, hostAccount),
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
    const conversation = async () => ({ journal: { appendItem: async () => {} } })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sweep fixture supplies only the host fields used by holds and switch controller.
    const host = {
      store: {
        hostId: records[0]!.location.executionHostId,
        getRecord: (id: string) => sessions.get(id) ?? null,
        getConversation: () => ({ currentFence: 1 }),
        isSessionTabVisible: () => true,
        isSessionInBackground: () => false,
        listVisibleSessionIds: () => candidates,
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
          const id = [...homes.entries()].find(([, p]) => p === home.path)?.[0] ?? 'a'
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
      sessions: new Set(candidates),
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
    const cold = new UsageLimitColdCuts({
      sessions,
      readLoadedCut: async () => cut,
      readSavedCut: async () => null,
      logger: host.logger,
      now: () => now,
      switchReset: (id, c) => holds.withSwitchReset(id, c)
    })
    const continued = new Set<string>()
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
      send: async ({ envelope: { sessionId } }) => {
        continued.add(sessionId)
        sends.push(hostAccount())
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
        candidates,
        activeCut: (id, cut) => (continued.has(id) ? null : cut),
        noteLimitedCut: () => {},
        continuable: () => true,
        eligible: (_id, c): c is HostUsageLimitCut & { resetsAt: number; turnEndedAt: number } =>
          c.resetsAt !== undefined && c.turnEndedAt !== undefined,
        publishScheduled: async () => {}
      })

    await sweep()
    expect(hostAccount()).toBe(simultaneous ? destination : 'a')
    expect(reads().sort()).toEqual(
      [...homes.values()].map((home) => join(home, 'models_cache.json')).sort()
    )
    expect(sends).toEqual([])
    read.mockClear()
    for (let i = 0; i < 3; i += 1) {
      now += 10_000
      await sweep()
    }
    expect(reads()).toEqual([])
    if (simultaneous) {
      expect(sends).toEqual([destination, destination])
    } else {
      expect(sends).toEqual([])
      now = NOW + HOUR + 20_000
      obsRev += 1
      await sweep()
      expect(hostAccount()).toBe('a')
      expect(sends).toEqual(Array(Math.min(chats, 2)).fill('a'))
    }
  })
})
