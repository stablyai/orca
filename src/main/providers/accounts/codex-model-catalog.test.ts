import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { indexAccountUsageObservations } from '#shared/agent-usage/rate-limits/account-usage-observations'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  activeCooldownKeys,
  effectiveProviderCooldowns
} from '#shared/settings/account-fallback-cooldowns'
import * as codexHarness from '../../codex-accounts/runtime-home/runtime-home-service-test-harness'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { createAccountSwitchController } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-account-switch-controller'
import { UsageLimitAccountHolds } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-account-hold'
import { UsageLimitColdCuts } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-cold-cuts'
import { runUsageLimitContinueSweep } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-sweep'
import type { UsageLimitSweepDeps } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-host-background'
import type { HostUsageLimitCut } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { StructuredAgentSessionMutationContext } from '../../native-chat/agent-session-wire/operations/structured-agent-session-mutation-context'
import { makeReading } from './automatic-switch.test-fixture'
import { MANAGED_ACCOUNT_LANES, switchAccountAfterLimit } from './automatic-account-switch'
import { automaticAccountSwitchReasonText } from './automatic-switch-reason'
import type { AutomaticSwitchAdapter } from './automatic-switch-adapter'
import { codexSelectedAccountLacksModel } from './codex-model-catalog'
import { hostSelectionId } from './host-account-mutation-queue'
import { resolveNextHostAccount } from './next-account-resolution'
import * as signIn from './next-account-sign-in'
import { managedSwitchHistory } from './account-refusals'
import { onwardAdapterMethods } from './automatic-switch-onward'
import { switchTargetHold } from '../../runtime/agent-session/installation/switch-target-hold'
import { TerminalRunFactsRegister } from '../../runtime/terminal/lifecycle/terminal-run-facts'
import { offHostLimitRecorder } from '../../runtime/terminal/recovery/terminal-usage-limit-cooldown'
import { detectCodexTerminalUsageLimit } from '../../runtime/terminal/recovery/terminal-usage-limit-detect'
import { TerminalUsageLimit } from '../../runtime/terminal/recovery/terminal-usage-limit'
import { paneRestartMover } from '../../runtime/terminal/recovery/terminal-usage-limit-restart-cases.test-fixture'
import {
  makePty,
  makeRow,
  movedToDone,
  PANE_KEY
} from '../../runtime/terminal/recovery/terminal-usage-limit.test-fixture'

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

function writeModelsCache(
  home: string,
  opts: { slugs: readonly string[]; fetchedAt: number; clientVersion?: string } | string
) {
  mkdirSync(home, { recursive: true })
  const body =
    typeof opts === 'string'
      ? opts
      : JSON.stringify({
          fetched_at: new Date(opts.fetchedAt).toISOString(),
          ...(opts.clientVersion !== undefined ? { client_version: opts.clientVersion } : {}),
          models: opts.slugs.map((slug) => ({ slug }))
        })
  writeFileSync(join(home, 'models_cache.json'), body)
}

function makeCodexPool(
  ids: readonly string[],
  opts?: {
    active?: string
    pickBy?: 'automatic' | 'person'
    signedInAt?: Partial<Record<string, number>>
  }
) {
  const root = mkdtempSync(join(tmpdir(), 'orca-codex-models-'))
  tempDirs.push(root)
  installFakeAppEnvironment({ getPath: () => root })
  const homes = new Map<string, string>()
  const settings: GlobalSettings = {
    ...getDefaultSettings(root),
    automaticAccountSwitching: true,
    codexShareHistoryAcrossAccounts: true,
    providerAccountOrder: { codex: [...ids] }
  }
  const active = opts?.active ?? ids[0] ?? null
  settings.activeCodexManagedAccountId = active
  settings.activeCodexManagedAccountIdsByRuntime = {
    host: active,
    wsl: {},
    ...(active && opts?.pickBy ? { hostPick: { id: active, by: opts.pickBy } } : {})
  }
  settings.codexManagedAccounts = ids.map((id) => {
    const auth = codexHarness.createCodexAuthJson(`${id}@example.test`, `acct-${id}`, `r-${id}`)
    const home = codexHarness.createManagedAuth(root, id, auth)
    homes.set(id, home)
    const rec = codexHarness.createCodexAccountRecord(id, `${id}@example.test`, `acct-${id}`, home)
    const at = opts?.signedInAt?.[id] ?? NOW - 72 * HOUR
    return { ...rec, createdAt: at, lastAuthenticatedAt: at, updatedAt: at }
  })
  return { root, homes, settings }
}

const roomObs = (entries: readonly [string, number, number?][]) =>
  indexAccountUsageObservations(
    null,
    entries.map(([id, used, resetMs]) => ({
      accountId: id,
      rateLimits: makeReading('codex', id, {
        weekly: [used, resetMs ?? NOW + 24 * HOUR],
        updatedAt: NOW
      })
    }))
  )

const chatSubject = (home: string, model?: string) => ({
  record: agentSessionRecordFixture({
    sessionId: `chat-${model ?? 'default'}`,
    provider: 'codex',
    accountHome: { variable: 'CODEX_HOME', path: home },
    options: model ? { model } : {}
  })
})

describe('Codex model-aware account resolution (Part A)', () => {
  it('handles the incident: skips fresh same-version B without model, and tries 2-day-old or other-version B last', async () => {
    const { homes, settings } = makeCodexPool(['a', 'b', 'c'])
    writeModelsCache(homes.get('a')!, {
      slugs: [LUNA, ASTRA],
      fetchedAt: NOW - HOUR,
      clientVersion: VER
    })
    writeModelsCache(homes.get('b')!, {
      slugs: [LUNA],
      fetchedAt: NOW - 2 * HOUR,
      clientVersion: VER
    })
    writeModelsCache(homes.get('c')!, {
      slugs: [LUNA, ASTRA],
      fetchedAt: NOW - HOUR,
      clientVersion: VER
    })

    const pick = (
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
        activeAccount: { id: 'a', home: homes.get('a')! },
        affectedChats: [chatSubject(homes.get('a')!, ASTRA)],
        skipHistoryCheck: true,
        now: NOW
      })

    // Fresh (2h) same-version list on B without ASTRA -> skips B, picks C.
    await expect(pick()).resolves.toMatchObject({ candidate: { id: 'c' } })

    // B's list 2 days old -> tried last: C wins even with unknown usage; if C is cooling down, B is tried last.
    writeModelsCache(homes.get('b')!, {
      slugs: [LUNA],
      fetchedAt: NOW - 48 * HOUR,
      clientVersion: VER
    })
    const abObs = roomObs([
      ['a', 100],
      ['b', 5]
    ])
    const cCooldown = { 'v1:m:c:all': NOW + HOUR }
    await expect(pick(abObs)).resolves.toMatchObject({ candidate: { id: 'c' } })
    await expect(pick(abObs, cCooldown)).resolves.toMatchObject({ candidate: { id: 'b' } })

    // B's list 2h old but another Codex version -> also tried last.
    writeModelsCache(homes.get('b')!, {
      slugs: [LUNA],
      fetchedAt: NOW - 2 * HOUR,
      clientVersion: '0.98.0'
    })
    await expect(pick(abObs)).resolves.toMatchObject({ candidate: { id: 'c' } })
    await expect(pick(abObs, cCooldown)).resolves.toMatchObject({ candidate: { id: 'b' } })
  })

  it('treats sign-in after list, empty/broken list, and unknown alias as eligible; skips all lacking with no-other-account', async () => {
    const { homes, settings } = makeCodexPool(['a', 'b', 'c'], {
      signedInAt: { a: NOW - 72 * HOUR, b: NOW - HOUR, c: NOW - 72 * HOUR }
    })
    writeModelsCache(homes.get('a')!, {
      slugs: [LUNA, ASTRA],
      fetchedAt: NOW - HOUR,
      clientVersion: VER
    })
    writeModelsCache(homes.get('b')!, {
      slugs: [LUNA],
      fetchedAt: NOW - 2 * HOUR,
      clientVersion: VER
    })
    writeModelsCache(homes.get('c')!, {
      slugs: [LUNA, ASTRA],
      fetchedAt: NOW - HOUR,
      clientVersion: VER
    })

    const pick = (model = ASTRA) =>
      resolveNextHostAccount({
        provider: 'codex',
        settings,
        observations: roomObs([
          ['a', 100],
          ['b', 5],
          ['c', 5]
        ]),
        cooldowns: undefined,
        launchEnv: {},
        activeAccount: { id: 'a', home: homes.get('a')! },
        affectedChats: [chatSubject(homes.get('a')!, model)],
        skipHistoryCheck: true,
        now: NOW
      })

    // Sign-in on B (1h ago) is newer than B's list (2h ago) -> B stays eligible.
    await expect(pick()).resolves.toMatchObject({ candidate: { id: 'b' } })

    // Move B's sign-in earlier so B's list is newer; empty or broken list still stays eligible.
    settings.codexManagedAccounts[1]!.lastAuthenticatedAt = NOW - 72 * HOUR
    writeModelsCache(homes.get('b')!, { slugs: [], fetchedAt: NOW - HOUR, clientVersion: VER })
    await expect(pick()).resolves.toMatchObject({ candidate: { id: 'b' } })
    writeModelsCache(homes.get('b')!, '{broken json')
    await expect(pick()).resolves.toMatchObject({ candidate: { id: 'b' } })

    // Model not in any saved list (custom provider / alias) -> B stays eligible.
    writeModelsCache(homes.get('b')!, { slugs: [LUNA], fetchedAt: NOW - HOUR, clientVersion: VER })
    await expect(pick('custom-provider-alias')).resolves.toMatchObject({ candidate: { id: 'b' } })

    // All other accounts lack ASTRA with fresh same-version lists -> wait with no-other-account, not all-cooling-down.
    writeModelsCache(homes.get('c')!, { slugs: [LUNA], fetchedAt: NOW - HOUR, clientVersion: VER })
    const none = await pick()
    expect(none).toMatchObject({ reason: 'no-other-account' })
    expect(automaticAccountSwitchReasonText('no-other-account', 'Codex')).toContain(
      "couldn't find another saved Codex account"
    )
    expect(automaticAccountSwitchReasonText('no-other-account', 'Codex')).not.toContain(
      'All saved Codex accounts are out of usage'
    )
  })

  it('bounds login checks per account to at most one per decision, and does not read models for one account', async () => {
    const { homes, settings } = makeCodexPool(['a', 'b', 'c'])
    writeModelsCache(homes.get('a')!, {
      slugs: [LUNA, ASTRA],
      fetchedAt: NOW - HOUR,
      clientVersion: VER
    })
    writeModelsCache(homes.get('b')!, { slugs: [LUNA], fetchedAt: NOW - HOUR, clientVersion: VER })
    writeModelsCache(homes.get('c')!, { slugs: [LUNA], fetchedAt: NOW - HOUR, clientVersion: VER })

    const loginSpy = vi.spyOn(signIn, 'hasCodexSubscription')
    // Single model with C eligible: no more login checks per account than baseline (no model).
    writeModelsCache(homes.get('c')!, {
      slugs: [LUNA, ASTRA],
      fetchedAt: NOW - HOUR,
      clientVersion: VER
    })
    loginSpy.mockClear()
    const baseline = await resolveNextHostAccount({
      provider: 'codex',
      settings,
      observations: roomObs([
        ['a', 100],
        ['b', 5],
        ['c', 5]
      ]),
      cooldowns: undefined,
      launchEnv: {},
      activeAccount: { id: 'a', home: homes.get('a')! },
      affectedChats: [chatSubject(homes.get('a')!)],
      skipHistoryCheck: true,
      now: NOW
    })
    expect(baseline).toMatchObject({ candidate: { id: 'b' } })
    const baselineCalls = loginSpy.mock.calls.length

    loginSpy.mockClear()
    const singleModel = await resolveNextHostAccount({
      provider: 'codex',
      settings,
      observations: roomObs([
        ['a', 100],
        ['b', 5],
        ['c', 5]
      ]),
      cooldowns: undefined,
      launchEnv: {},
      activeAccount: { id: 'a', home: homes.get('a')! },
      affectedChats: [chatSubject(homes.get('a')!, ASTRA)],
      skipHistoryCheck: true,
      now: NOW
    })
    expect(singleModel).toMatchObject({ candidate: { id: 'c' } })
    expect(loginSpy.mock.calls.length).toBeLessThanOrEqual(baselineCalls)

    // Multi-model (trigger LUNA + second ASTRA): Pass 1 finds nobody for both (C fails login);
    // Pass 2 falls back to trigger LUNA -> picks B, and C's login is still checked at most once.
    loginSpy.mockImplementation(async (acct) => acct.id !== 'c')
    loginSpy.mockClear()
    const multi = await resolveNextHostAccount({
      provider: 'codex',
      settings,
      observations: roomObs([
        ['a', 100],
        ['b', 5],
        ['c', 5]
      ]),
      cooldowns: undefined,
      launchEnv: {},
      activeAccount: { id: 'a', home: homes.get('a')! },
      affectedChats: [chatSubject(homes.get('a')!, LUNA), chatSubject(homes.get('a')!, ASTRA)],
      skipHistoryCheck: true,
      now: NOW
    })
    expect(multi).toMatchObject({ candidate: { id: 'b' } })
    const countsByAccount = new Map<string, number>()
    for (const [acct] of loginSpy.mock.calls) {
      countsByAccount.set(acct.id, (countsByAccount.get(acct.id) ?? 0) + 1)
    }
    expect(countsByAccount.get('c')).toBe(1)
    expect(countsByAccount.get('b')).toBe(1)
    for (const count of countsByAccount.values()) {
      expect(count).toBeLessThanOrEqual(1)
    }

    // One account: returns no-other-account without checking logins.
    const single = makeCodexPool(['a'])
    loginSpy.mockClear()
    await expect(
      resolveNextHostAccount({
        provider: 'codex',
        settings: single.settings,
        observations: roomObs([['a', 100]]),
        cooldowns: undefined,
        launchEnv: {},
        activeAccount: { id: 'a', home: single.homes.get('a')! },
        affectedChats: [chatSubject(single.homes.get('a')!, ASTRA)],
        skipHistoryCheck: true,
        now: NOW
      })
    ).resolves.toMatchObject({ reason: 'no-other-account' })
    expect(loginSpy).toHaveBeenCalledTimes(0)
  })
})

describe('Part B: selected account lacking model treated as spentHost after automatic pick only', () => {
  it('respects automatic pick vs hand pick vs switching off', async () => {
    const { homes, settings } = makeCodexPool(['a', 'b', 'c'], { active: 'b', pickBy: 'automatic' })
    writeModelsCache(homes.get('a')!, {
      slugs: [LUNA, ASTRA],
      fetchedAt: NOW - HOUR,
      clientVersion: VER
    })
    writeModelsCache(homes.get('b')!, { slugs: [LUNA], fetchedAt: NOW - HOUR, clientVersion: VER })

    await expect(
      codexSelectedAccountLacksModel(settings, 'b', ASTRA, { home: homes.get('a')! }, NOW)
    ).resolves.toBe(true)

    // Hand pick: stays picked.
    settings.activeCodexManagedAccountIdsByRuntime = {
      host: 'b',
      wsl: {},
      hostPick: { id: 'b', by: 'person' }
    }
    await expect(
      codexSelectedAccountLacksModel(settings, 'b', ASTRA, { home: homes.get('a')! }, NOW)
    ).resolves.toBe(false)

    // Switching off: never activates.
    settings.activeCodexManagedAccountIdsByRuntime = {
      host: 'b',
      wsl: {},
      hostPick: { id: 'b', by: 'automatic' }
    }
    settings.automaticAccountSwitching = false
    await expect(
      codexSelectedAccountLacksModel(settings, 'b', ASTRA, { home: homes.get('a')! }, NOW)
    ).resolves.toBe(false)
  })

  it('moves an astra terminal to C after luna automatically picked B, and stays on hand-picked B', async () => {
    const runTerminalCase = async (pickBy: 'automatic' | 'person') => {
      const { homes, settings: initial } = makeCodexPool(['a', 'b', 'c'], { active: 'a' })
      let settings = initial
      writeModelsCache(homes.get('a')!, {
        slugs: [LUNA, ASTRA],
        fetchedAt: NOW - HOUR,
        clientVersion: VER
      })
      writeModelsCache(homes.get('b')!, {
        slugs: [LUNA],
        fetchedAt: NOW - HOUR,
        clientVersion: VER
      })
      writeModelsCache(homes.get('c')!, {
        slugs: [LUNA, ASTRA],
        fetchedAt: NOW - HOUR,
        clientVersion: VER
      })
      const getSettings = () => settings
      const updateSettings = (p: Partial<GlobalSettings>) => {
        settings = { ...settings, ...p }
      }
      const store = { getSettings, updateSettings, flushPendingOrThrowAsync: async () => {} }
      const usage = {
        cachedAccountUsage: () =>
          roomObs([
            ['a', 100],
            ['b', 5],
            ['c', 5]
          ]),
        cachedUsageRevision: () => 1,
        cachedAntigravityAccounts: () => []
      }
      const hostAccount = () => hostSelectionId('codex', getSettings())
      const hostHome = async () => {
        const path = homes.get(hostAccount() ?? '')
        return path ? { variable: 'CODEX_HOME' as const, path } : null
      }
      const panes = [0, 1].map((i) => ({
        agent: 'codex' as const,
        pty: { ...makePty(`pty-${i}`), launchToken: `tok-${i}` },
        paneKey: i === 0 ? PANE_KEY : 'tab-1:leaf-2',
        session: {
          key: 'session_id' as const,
          id: `sess-${i}`,
          transcriptPath: join(homes.get('a')!, 'projects', `sess-${i}.jsonl`)
        }
      }))
      const paneAccts = new Map<string, string | null | undefined>([
        ['pty-0', 'a'],
        ['pty-1', 'a']
      ])
      const rows = new Map(
        panes.map((p, i) => [
          p.paneKey,
          makeRow({
            agentType: 'codex',
            paneKey: p.paneKey,
            model: i === 0 ? LUNA : ASTRA,
            stateStartedAt: NOW - 1000 + i * 10,
            mainAgent: {
              state: 'done',
              outcome: 'failure',
              stateStartedAt: NOW - 1000 + i * 10,
              failure: { error: 'usage_limit_exceeded', message: 'limit', resetsAt: NOW + 3 * HOUR }
            }
          })
        ])
      )
      const mover = paneRestartMover(() => true, panes, rows)
      const adapter: AutomaticSwitchAdapter = {
        provider: 'codex',
        label: 'Codex',
        ...managedSwitchHistory('codex', getSettings, () => usage),
        idle: () => true,
        stateKey: () => 'k',
        targetHold: switchTargetHold('codex', getSettings, () => usage, hostAccount),
        modelHold: (account, model, source, now, cache) =>
          codexSelectedAccountLacksModel(
            getSettings(),
            account === undefined ? hostAccount() : account,
            model,
            source,
            now,
            cache
          ),
        ...onwardAdapterMethods('codex', getSettings),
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
              now: () => NOW,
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
          ),
        terminal: {
          agents: ['codex'],
          resumes: true,
          limit: detectCodexTerminalUsageLimit,
          panes: async () => panes,
          paneForKey: (k) => panes.find((p) => p.paneKey === k) ?? null,
          paneAccount: (p) => paneAccts.get(p.pty.ptyId),
          hostAccount,
          noteOffHostLimit: offHostLimitRecorder(() => store, 'codex'),
          paneStillMoves: async () => true,
          noteRestarted: (ptyId, acct) => paneAccts.set(ptyId, acct)
        }
      }
      const trigger = new TerminalUsageLimit({
        runFacts: new TerminalRunFactsRegister(),
        isSwitchingEnabled: () => true,
        adapters: () => new Map([['codex', adapter]]),
        paneMover: () => mover,
        hostLaunchHome: hostHome,
        readHookRow: (k) => rows.get(k) ?? null,
        phaseOf: () => 'done',
        readCooldowns: () => effectiveProviderCooldowns(getSettings(), 'codex', usage, NOW),
        now: () => NOW
      })

      if (pickBy === 'automatic') {
        // Luna stops first -> automatically picks B.
        trigger.observe(movedToDone({ paneKey: panes[0]!.paneKey }))
        expect(
          await trigger.awaitLimitSwitch(
            panes[0]!.paneKey,
            rows.get(panes[0]!.paneKey)!.stateStartedAt
          )
        ).toEqual({
          outcome: 'moved',
          continued: true
        })
        expect([hostAccount(), paneAccts.get(panes[0]!.pty.ptyId)]).toEqual(['b', 'b'])
      } else {
        // Person picked B by hand before astra stops.
        updateSettings({
          activeCodexManagedAccountId: 'b',
          activeCodexManagedAccountIdsByRuntime: {
            host: 'b',
            wsl: {},
            hostPick: { id: 'b', by: 'person' }
          }
        })
      }

      // Astra stops next on A.
      trigger.observe(movedToDone({ paneKey: panes[1]!.paneKey }))
      expect(
        await trigger.awaitLimitSwitch(
          panes[1]!.paneKey,
          rows.get(panes[1]!.paneKey)!.stateStartedAt
        )
      ).toEqual({
        outcome: 'moved',
        continued: true
      })
      return { host: hostAccount(), astraPane: paneAccts.get(panes[1]!.pty.ptyId) }
    }

    expect(await runTerminalCase('automatic')).toEqual({ host: 'c', astraPane: 'c' })
    expect(await runTerminalCase('person')).toEqual({ host: 'b', astraPane: 'b' })
  })

  it('when A is at limit (3h), B is selected without model, and C resets earlier (1h), shows no-other-account and continues on C once C resets', async () => {
    let now = NOW
    const { homes, settings: initial } = makeCodexPool(['a', 'b', 'c'], {
      active: 'b',
      pickBy: 'automatic'
    })
    let settings: GlobalSettings = {
      ...initial,
      accountCooldowns: { codex: { 'v1:m:a:all': NOW + 3 * HOUR, 'v1:m:c:all': NOW + HOUR } }
    }
    writeModelsCache(homes.get('a')!, {
      slugs: [LUNA, ASTRA],
      fetchedAt: NOW - HOUR,
      clientVersion: VER
    })
    writeModelsCache(homes.get('b')!, { slugs: [LUNA], fetchedAt: NOW - HOUR, clientVersion: VER })
    writeModelsCache(homes.get('c')!, {
      slugs: [LUNA, ASTRA],
      fetchedAt: NOW - HOUR,
      clientVersion: VER
    })

    const getSettings = () => settings
    const updateSettings = (p: Partial<GlobalSettings>) => {
      settings = { ...settings, ...p }
    }
    let obsRev = 1
    const usage = {
      cachedAccountUsage: () =>
        indexAccountUsageObservations(null, [
          {
            accountId: 'a',
            rateLimits: makeReading('codex', 'a', { weekly: [100, NOW + 3 * HOUR], updatedAt: now })
          },
          {
            accountId: 'b',
            rateLimits: makeReading('codex', 'b', { weekly: [5, NOW + 24 * HOUR], updatedAt: now })
          },
          {
            accountId: 'c',
            rateLimits: makeReading('codex', 'c', {
              weekly: [now < NOW + HOUR ? 100 : 5, NOW + HOUR],
              updatedAt: now
            })
          }
        ]),
      cachedUsageRevision: () => obsRev,
      cachedAntigravityAccounts: () => []
    }
    const hostAccount = () => hostSelectionId('codex', getSettings())
    const hostHome = async () => ({
      variable: 'CODEX_HOME' as const,
      path: homes.get(hostAccount()!)!
    })
    const chatId = 'astra-chat'
    const record = agentSessionRecordFixture({
      sessionId: chatId,
      provider: 'codex',
      accountHome: { variable: 'CODEX_HOME', path: homes.get('a')! },
      launchedAccount: {
        fence: 1,
        accountId: 'a',
        route: 'managed',
        accountHome: { variable: 'CODEX_HOME', path: homes.get('a')! }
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
      stateKey: (t) =>
        `${hostAccount()}:${activeCooldownKeys(getSettings(), 'codex', usage.cachedAccountUsage(), t).join(',')}`,
      targetHold: switchTargetHold('codex', getSettings, () => usage, hostAccount),
      modelHold: (account, model, source, t, cache) =>
        codexSelectedAccountLacksModel(
          getSettings(),
          account === undefined ? hostAccount() : account,
          model,
          source,
          t,
          cache
        ),
      ...onwardAdapterMethods('codex', getSettings),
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

    // At NOW: C is cooling down (1h), A is cooling down (3h), B lacks ASTRA.
    await sweep()
    expect(hostAccount()).toBe('b')
    expect(sends).toEqual([])
    expect(notes.at(-1)).toContain("couldn't find another saved Codex account")
    expect(notes.at(-1)).not.toContain('All saved Codex accounts are out of usage')

    // At NOW + 1h + 1s: C's cooldown expires while A still has 2h left -> switches to C and continues on C!
    now = NOW + HOUR + 1000
    obsRev += 1
    await sweep()
    expect(hostAccount()).toBe('c')
    await sweep()
    expect(sends).toEqual(['c'])
  })
})
