import { onwardAdapterMethods } from '../../../providers/accounts/automatic-switch-onward'
import { managedSwitchHistory } from '../../../providers/accounts/account-refusals'
// @orca-isolated-worker -- Isolates installed Claude profile router, fake app paths, and AGY_HOST_SELECTION.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { automaticAccountSwitchAfter } from '../../../../shared/settings/host-owned-settings'
import { AGY_HOST_SELECTION } from '../../../antigravity/accounts/agy-account-selection'
import { agyCooldownKey } from '../../../antigravity/accounts/agy-quota-group'
import { antigravityHostAccountHome } from '../../../antigravity/acp/antigravity-host-acp'
import { installClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { claudeStateFile } from '../../../claude-accounts/sign-in/claude-account-folder'
import * as codexHarness from '../../../codex-accounts/runtime-home/runtime-home-service-test-harness'
import { effectiveProviderCooldowns } from '#shared/settings/account-fallback-cooldowns'
import { indexAccountUsageObservations } from '#shared/agent-usage/rate-limits/account-usage-observations'
import { makeReading } from '../../../providers/accounts/automatic-switch.test-fixture'
import * as managedSwitch from '../../../providers/accounts/automatic-account-switch'
import { switchAntigravityAfterLimit } from '../../../providers/accounts/automatic-antigravity-account-switch'
import * as agyFixture from '../../../providers/accounts/automatic-antigravity-account-switch.test-fixture'
import { followAgyHostMove } from '../../../providers/accounts/automatic-antigravity-follow'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import { hostSelectionId } from '../../../providers/accounts/host-account-mutation-queue'
import * as shellEnvironment from '../../agent-session/environment/structured-agent-shell-environment'
import { switchTargetHold } from '../../agent-session/installation/switch-target-hold'
import { TerminalRunFactsRegister } from '../lifecycle/terminal-run-facts'
import {
  activePatch,
  delayedDelivery,
  paneRestartMover,
  type PaneRestartOptions
} from './terminal-usage-limit-restart-cases.test-fixture'
import { offHostLimitRecorder } from './terminal-usage-limit-cooldown'
import * as detect from './terminal-usage-limit-detect'
import type * as telemetryClient from '../../../telemetry/client'
import { makePty, makeRow, movedToDone, PANE_KEY } from './terminal-usage-limit.test-fixture'
import { TerminalUsageLimit } from './terminal-usage-limit'

const tracked = vi.hoisted((): { event: string; props: Record<string, unknown> }[] => [])
vi.mock('../../../telemetry/client', async (orig) => ({
  ...(await orig<typeof telemetryClient>()),
  track: (event: string, props: Record<string, unknown>) => tracked.push({ event, props })
}))

const NOW = Date.UTC(2026, 11, 24, 18, 0, 0)
const HOUR = 60 * 60_000
const B_CD = NOW + 3 * HOUR
const A_RESET = NOW + 2 * HOUR
const MOVED = { outcome: 'moved', continued: true } as const
const AGY_CREDS = [agyFixture.SOURCE, agyFixture.DESTINATION, agyFixture.THIRD, agyFixture.FOURTH]
const CLAUDE_TOK = JSON.stringify({
  claudeAiOauth: {
    accessToken: 't',
    refreshToken: 'r',
    expiresAt: NOW + HOUR,
    refreshTokenExpiresAt: NOW + 24 * HOUR
  }
})
const tempDirs: string[] = []
const tick = () => new Promise<void>((r) => setImmediate(() => setImmediate(() => setImmediate(r))))
const LIMIT_FN = {
  claude: detect.detectClaudeTerminalUsageLimit,
  codex: detect.detectCodexTerminalUsageLimit,
  antigravity: detect.detectAntigravityTerminalUsageLimit
} as const

beforeEach(() => {
  tracked.length = 0
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  installClaudeProfileRouter(undefined)
  agyFixture.stopAgyHarnessRateLimits()
  AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

async function setup(
  o: PaneRestartOptions & {
    agyReadings?: Record<string, Parameters<typeof agyFixture.storedAccount>[2]>
    extraFb?: Record<string, number>
    startedAt?: readonly number[]
    now?: () => number
  }
) {
  const { provider } = o
  const isAgy = provider === 'antigravity'
  const host = o.host === undefined ? 'b' : o.host
  const order = o.order ?? ['a', 'b', 'c']
  const root = mkdtempSync(join(tmpdir(), `orca-spent-${provider}-`))
  tempDirs.push(root)
  const homes = new Map<string, string>()
  const spent = o.spent ?? (host ? [host] : [])
  let settings: GlobalSettings = { ...getDefaultSettings(root), automaticAccountSwitching: true }
  let agy: Awaited<ReturnType<typeof agyFixture.createAgyHarness>> | undefined
  let [rev, cooldownSaves] = [1, 0]
  const agyReadings = o.agyReadings ? { ...o.agyReadings } : undefined

  const getSettings = () => settings
  const updateSettings = (p: Partial<GlobalSettings>) => {
    if ('accountCooldowns' in p || 'accountFallbackCooldowns' in p) {
      cooldownSaves += 1
    }
    settings = { ...settings, ...p }
  }
  const store = { getSettings, updateSettings, flushPendingOrThrowAsync: async () => {} }
  const now = o.now ?? (() => NOW)
  const isEnabled = () => settings.automaticAccountSwitching === true
  const cd = Object.fromEntries(
    spent.map((id) => [isAgy ? agyCooldownKey(id, 'gemini') : `v1:m:${id}:all`, B_CD])
  )
  if (isAgy) {
    agy = await agyFixture.createAgyHarness(root, {
      selectedAccountId: host ?? undefined,
      accounts: order.map((id, i) =>
        agyFixture.storedAccount(id, AGY_CREDS[i]!, o.agyReadings?.[id])
      ),
      onVaultRead: o.onSelect,
      now
    })
    AGY_HOST_SELECTION.note(host === null ? { selectedAccountId: null, accounts: [] } : agy.vault())
    settings = { ...agy.settings(), automaticAccountSwitching: true }
  } else {
    installFakeAppEnvironment({ getPath: () => root })
    Object.assign(settings, activePatch(provider, host!), {
      providerAccountOrder: { [provider]: [...order] }
    })
    if (provider === 'claude') {
      const router = new ClaudeProfileRouter({
        getSettings,
        dataRoot: root,
        userHome: root,
        env: {}
      })
      settings.claudeManagedAccounts = order.map((id) => {
        const home = router.accountHome(id)
        homes.set(id, home)
        mkdirSync(home, { recursive: true })
        const oauthAccount = { emailAddress: `${id}@x.invalid`, organizationUuid: `o-${id}` }
        writeFileSync(claudeStateFile(home, root), JSON.stringify({ oauthAccount }))
        writeFileSync(join(home, '.credentials.json'), CLAUDE_TOK)
        return {
          id,
          email: oauthAccount.emailAddress,
          organizationUuid: oauthAccount.organizationUuid,
          authMethod: 'subscription-oauth' as const,
          managedAuthPath: home,
          createdAt: 1,
          updatedAt: 1,
          lastAuthenticatedAt: 1
        }
      })
      installClaudeProfileRouter(router)
    } else {
      settings.codexShareHistoryAcrossAccounts = o.resumes ?? true
      settings.codexManagedAccounts = order.map((id) => {
        const auth = codexHarness.createCodexAuthJson(`${id}@x.invalid`, `p-${id}`, 'r')
        const home = codexHarness.createManagedAuth(root, id, auth)
        homes.set(id, home)
        return codexHarness.createCodexAccountRecord(id, `${id}@x.invalid`, `p-${id}`, home)
      })
    }
  }
  settings.accountCooldowns = { [provider]: { ...cd, ...o.extraCd } }
  if (o.extraFb) {
    settings.accountFallbackCooldowns = { [provider]: { ...o.extraFb } }
  }

  const at = (i: number) => o.startedAt?.[i] ?? NOW - 1000 + i * 5
  const n = o.paneCount ?? 1
  const paneAccts = new Map<string, string | null | undefined>()
  const rows = new Map<string, ReturnType<typeof makeRow>>()
  const failure = {
    claude: {
      error: 'rate_limit',
      message: o.noReset ? "You've hit your limit" : "You've hit your limit · resets 8pm (UTC)"
    },
    codex: {
      error: 'usage_limit_exceeded',
      message: "You've hit your usage limit.",
      ...(o.noReset ? {} : { resetsAt: A_RESET })
    },
    antigravity: { error: 'error', message: 'Individual quota reached. Resets in 2h0m0s.' }
  }[provider]
  const panes: AutomaticSwitchTerminalPane[] = Array.from({ length: n }, (_, i) => {
    const acct = o.accounts?.[i] ?? order[0] ?? 'a'
    const paneKey = n === 1 ? PANE_KEY : `tab-1:leaf-${i + 1}`
    const pty = makePty(`pty-${i}`)
    const session = isAgy
      ? { key: 'conversation_id' as const, id: `conv-${i}` }
      : {
          key: 'session_id' as const,
          id: `sess-${i}`,
          transcriptPath: join(homes.get(acct)!, 'projects', `sess-${i}.jsonl`)
        }
    paneAccts.set(pty.ptyId, acct)
    const model = isAgy ? 'gemini-4-neon-high' : o.models?.[i]
    const paneFailure =
      o.resets?.[i] !== undefined
        ? isAgy
          ? {
              ...failure,
              message: `Individual quota reached. Resets in ${Math.round((o.resets[i]! - at(i)) / HOUR)}h0m0s.`
            }
          : { ...failure, resetsAt: o.resets[i] }
        : failure
    rows.set(
      paneKey,
      makeRow({
        agentType: provider,
        paneKey,
        ...(model ? { model } : {}),
        ...(isAgy ? { providerSession: session } : {}),
        stateStartedAt: at(i),
        mainAgent: {
          state: 'done',
          outcome: 'failure',
          stateStartedAt: at(i),
          failure: paneFailure
        }
      })
    )
    return {
      agent: provider,
      pty,
      paneKey,
      session,
      ...(o.cannotFollow ? { cannotFollow: true } : {})
    }
  })
  const hostAccount = () =>
    isAgy ? AGY_HOST_SELECTION.current() : hostSelectionId(provider, settings)
  const hostHome = async () => {
    if (isAgy) {
      return antigravityHostAccountHome(root)
    }
    const path = homes.get(hostAccount() ?? '')
    const variable =
      provider === 'claude' ? ('CLAUDE_CONFIG_DIR' as const) : ('CODEX_HOME' as const)
    return path ? { variable, path } : null
  }
  const noteOffHostLimit = vi.fn(offHostLimitRecorder(() => store, provider))
  const runFacts = new TerminalRunFactsRegister()
  const mover = paneRestartMover(isEnabled, panes, rows, o.delivery)
  const usage =
    o.room && !isAgy
      ? {
          cachedAccountUsage: () =>
            indexAccountUsageObservations(
              null,
              order.map((accountId) => ({
                accountId,
                rateLimits: makeReading(provider, accountId, {
                  weekly: [accountId === 'c' ? 100 : 99, B_CD],
                  updatedAt: NOW
                })
              }))
            ),
          cachedUsageRevision: () => 1,
          cachedAntigravityAccounts: () => []
        }
      : agyReadings && isAgy
        ? {
            cachedAccountUsage: () => new Map(),
            cachedUsageRevision: () => rev,
            cachedAntigravityAccounts: () =>
              order.map((accountId) => ({
                accountId,
                email: `${accountId}@example.invalid`,
                active: hostAccount() === accountId,
                rateLimits: agyReadings[accountId] ?? null
              }))
          }
        : null
  const baseDeps = { settings: getSettings, saveState: updateSettings, now }
  const switchSpy = vi.fn<AutomaticSwitchAdapter['switch']>(async (input) => {
    await o.onSwitchStart?.()
    if (isAgy) {
      return switchAntigravityAfterLimit(input, {
        ...baseDeps,
        runtime: {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test runtime only reads getSettings.
          requireStore: () => ({ getSettings }) as never,
          getUsageRateLimits: () => null,
          onAntigravityAccountSwitched: async () => {
            AGY_HOST_SELECTION.note(agy!.vault())
            return {}
          }
        },
        flushState: async () => {},
        launchEnvironment: async () => ({ HOME: root }),
        service: agy!.service
      })
    }
    return managedSwitch.switchAccountAfterLimit(
      { ...input, provider },
      {
        ...baseDeps,
        lane: managedSwitch.MANAGED_ACCOUNT_LANES[provider],
        rateLimits: usage,
        launchEnv: () => o.launchEnv ?? {},
        launchHome: hostHome,
        hostLaunchHome: hostHome,
        transcript: async () => undefined,
        canPrepare: () => true,
        select: async (nextId, beforeCommit) => {
          await o.onSelect?.()
          beforeCommit(() => true)
          updateSettings(activePatch(provider, nextId))
          return { activeAccountId: nextId }
        }
      }
    )
  })
  const followHostMove = isAgy
    ? followAgyHostMove(
        { settings: getSettings, isAgyHost: () => true, requireStore: () => store },
        AGY_HOST_SELECTION.target
      )
    : undefined
  const adapter: AutomaticSwitchAdapter = {
    provider,
    label: isAgy ? 'Antigravity' : provider === 'claude' ? 'Claude' : 'Codex',
    ...(isAgy
      ? { after: () => automaticAccountSwitchAfter(settings, provider) }
      : managedSwitchHistory(provider, getSettings, () => usage)),
    idle: () => true,
    stateKey: () => 'k',
    targetHold: switchTargetHold(
      provider,
      getSettings,
      () => usage,
      isAgy ? undefined : hostAccount
    ),
    ...onwardAdapterMethods(provider, getSettings),
    followHostMove,
    switch: switchSpy,
    terminal: {
      agents: [provider],
      resumes: o.resumes ?? true,
      limit: LIMIT_FN[provider],
      panes: async () => panes,
      paneForKey: (k) => panes.find((p) => p.paneKey === k) ?? null,
      paneAccount: (p) => paneAccts.get(p.pty.ptyId),
      hostAccount,
      noteOffHostLimit,
      paneStillMoves: async () => {
        await o.onMoveCheck?.()
        return true
      },
      noteRestarted: (ptyId, acct) => paneAccts.set(ptyId, acct)
    }
  }
  const trigger = new TerminalUsageLimit({
    runFacts,
    isSwitchingEnabled: isEnabled,
    adapters: () => new Map([[provider, adapter]]),
    paneMover: () => mover,
    hostLaunchHome: hostHome,
    readHookRow: (k) => rows.get(k) ?? null,
    phaseOf: () => 'done',
    readCooldowns: () => effectiveProviderCooldowns(settings, provider, usage, now()),
    now
  })
  return {
    send: (kind: 'driving' | 'orchestration') =>
      runFacts.recordInput(panes[0]!.pty.ptyId, kind, kind === 'driving' ? '\x1b[A' : 'New mail'),
    switchSpy,
    noteOffHostLimit,
    hostAccount,
    settings: getSettings,
    setSettings: updateSettings,
    saves: () => cooldownSaves,
    setAgyReading: async (id: string, reading: Parameters<typeof agyFixture.storedAccount>[2]) => {
      if (agyReadings) {
        agyReadings[id] = reading
      }
      rev += 1
      await agy?.service.runPromptFreeUsageOp(async ({ store: vaultStore }) => {
        const vault = await vaultStore.read()
        const acc = vault.accounts.find((a) => a.id === id)
        if (acc) {
          acc.usage = reading
            ? [
                {
                  target: { runtime: 'host', wslDistro: null },
                  rateLimits: reading,
                  source: 'active'
                }
              ]
            : []
          await vaultStore.write(vault)
        }
      })
    },
    paneAccount: (i = 0) => paneAccts.get(panes[i]!.pty.ptyId),
    stop: (i = 0, turn = 0, signedOut = false, failureMessage?: string) => {
      const row = rows.get(panes[i]!.paneKey)!
      if (signedOut) {
        const error = provider === 'claude' ? 'authentication_failed' : 'unauthorized'
        row.mainAgent!.failure = { error, message: 'Signed out' }
      } else if (failureMessage !== undefined) {
        row.mainAgent!.failure = { error: 'error', message: failureMessage }
      }
      row.stateStartedAt = row.mainAgent!.stateStartedAt = at(i) + turn
      trigger.observe(movedToDone({ paneKey: panes[i]!.paneKey }))
      return Promise.resolve(trigger.awaitLimitSwitch(panes[i]!.paneKey, row.stateStartedAt))
    }
  }
}

it.each([
  ['claude', 'older', NOW - 500],
  ['codex', 'older', NOW - 500],
  ['claude', 'newer', NOW - 2000],
  ['codex', 'newer', NOW - 2000]
] as const)(
  'blocks a refilled %s account only for a %s terminal stop',
  async (provider, stop, at) => {
    const h = await setup({ provider, host: 'b', spent: [], accounts: ['a'] })
    const receipt = `renewed:${at}:v1:m:a:all:${NOW + 24 * HOUR}`
    h.setSettings({ automaticAccountSwitchHandledCuts: { [provider]: [receipt] } })
    await h.stop(0)
    expect(h.noteOffHostLimit).toHaveBeenCalled()
    const marks = h.settings().accountCooldowns?.[provider] ?? {}
    expect('v1:m:a:all' in marks).toBe(stop === 'newer')
  }
)

const staggerTwo = async (
  h: Awaited<ReturnType<typeof setup>>,
  gate: PromiseWithResolvers<void>
) => {
  const p1 = h.stop(0)
  await tick()
  const p2 = h.stop(1)
  await tick()
  gate.resolve()
  return Promise.all([p1, p2])
}

describe('terminal limit when host is already on a spent account', () => {
  it.each(['claude', 'codex', 'antigravity'] as const)(
    'reports cooldown room only for metered %s stops',
    async (provider) => {
      const h = await setup({ provider, spent: ['b', 'c'] })
      await h.stop()
      const attempt = tracked.findLast((e) => e.event === 'automatic_account_switch_attempt')?.props
      expect(attempt?.skip_reason).toBe('all-cooling-down')
      expect(attempt?.cooldown_room).toBe(provider === 'antigravity' ? undefined : 'other')
    }
  )

  it('concurrent and staggered stops move all terminals to C without cancelling each other', async () => {
    const sameTick = Promise.withResolvers<void>()
    const claude = await setup({
      provider: 'claude',
      order: ['a', 'b', 'c', 'd'],
      paneCount: 2,
      onSwitchStart: () => sameTick.promise
    })
    const pair = [claude.stop(0), claude.stop(1)]
    sameTick.resolve()
    expect(await Promise.all(pair)).toEqual([MOVED, MOVED])
    expect(claude.switchSpy).toHaveBeenCalledTimes(1)

    for (const provider of ['codex', 'antigravity'] as const) {
      const gate = Promise.withResolvers<void>()
      let hold = false
      const h = await setup({
        provider,
        order: ['a', 'b', 'c', 'd'],
        paneCount: 2,
        noReset: true,
        onSelect: () => {
          if (!hold) {
            return undefined
          }
          hold = false
          return gate.promise
        }
      })
      hold = true
      expect(await staggerTwo(h, gate)).toEqual([MOVED, MOVED])
      expect([h.paneAccount(0), h.paneAccount(1)]).toEqual(['c', 'c'])
    }
  })
})

it.each([
  ['both refuse', 'b', 1, 'codex'],
  ['both refuse', 'b', 1, 'claude'],
  ['driving', 'a', 1, 'codex'],
  ['orchestration', 'a', 1, 'codex'],
  ['rejected', 'a', 1, 'codex'],
  ['early refusal', 'b', 1, 'codex'],
  ['b signs out', 'a', 1, 'codex'],
  ['b signs out', 'a', 1, 'claude'],
  ['fresh pane joins', 'b', 2, 'codex'],
  ['fresh pane joins', 'a', 3, 'codex'],
  ['fresh pane joins', 'a', 4, 'codex'],
  ['fresh pane joins', 'a', 6, 'codex'],
  ['host moved', 'a', 1, 'codex'],
  ['person picked', 'a', 1, 'codex']
] as const)(
  'keeps pane refusals local when %s (%s, %i panes, %s)',
  async (scenario, expected, count, provider) => {
    const signedOut = scenario === 'b signs out'
    const foreign = scenario === 'driving' || scenario === 'orchestration'
    const early = scenario === 'early refusal'
    const rejected = scenario === 'rejected'
    const delivery = foreign || rejected || early ? delayedDelivery() : undefined
    const extra = count > 3
    const moved = scenario === 'host moved' || scenario === 'person picked'
    let gate: PromiseWithResolvers<void> | undefined
    const h = await setup({
      provider,
      host: 'a',
      order: moved || extra ? ['a', 'b', 'c'] : ['a', 'b'],
      spent: [],
      noReset: true,
      room: true,
      resets: signedOut ? [NOW + 3 * HOUR] : undefined,
      paneCount: count,
      delivery,
      accounts: count === 2 ? ['a', 'b'] : extra ? ['c'] : undefined,
      onSwitchStart: () => gate?.promise
    })
    if (extra) {
      // The first pane has one more refusal, so the fresh pane has to wait twice.
      expect(await h.stop(0, -40)).toEqual(MOVED)
      h.setSettings({ accountCooldowns: { codex: { 'v1:m:c:all': B_CD } } })
    }
    const older = Array.from({ length: Math.max(1, count - 1) }, (_, i) => i)
    const stopOlder = (turn: number) => Promise.all(older.map((i) => h.stop(i, turn)))
    const first = stopOlder(0)
    if (delivery) {
      await delivery.started.promise
      expect(h.paneAccount()).toBe('b')
      if (foreign) {
        h.send(scenario)
      }
      if (early) {
        expect(await h.stop(0, 10)).toMatchObject({ outcome: 'unmoved' })
      }
      delivery.accepted.resolve(!rejected)
    }
    expect(await first).toEqual(older.map(() => ({ ...MOVED, continued: !rejected })))
    expect(h.paneAccount()).toBe('b')
    if (moved) {
      h.setSettings({
        ...activePatch('codex', 'a'),
        ...(scenario === 'person picked' && { automaticAccountSwitchFloors: { codex: NOW - 995 } })
      })
    }
    if (count > 1) {
      if (count > 2) {
        h.setSettings(activePatch('codex', 'a'))
        expect(await stopOlder(40)).toEqual(older.map(() => MOVED))
      }
      gate = Promise.withResolvers<void>()
      const pending = stopOlder(80)
      await tick()
      const fresh = h.stop(count - 1)
      await tick()
      gate.resolve()
      expect(await pending).toMatchObject(older.map(() => ({ outcome: 'unmoved' })))
      expect(await fresh).toEqual(MOVED)
      expect(h.paneAccount(count - 1)).toBe(count === 2 ? 'a' : 'b')
    } else if (!early) {
      if (signedOut || scenario === 'both refuse') {
        h.send('driving')
        h.send('orchestration')
      }
      if (signedOut || provider === 'claude') {
        h.setSettings({ accountCooldowns: {} })
      }
      const result = await h.stop(0, 10, signedOut)
      expect(result).toMatchObject(
        expected === 'a' ? { outcome: 'moved', continued: !rejected } : { outcome: 'unmoved' }
      )
      expect(h.hostAccount()).toBe(expected)
    }
    expect(h.paneAccount()).toBe(expected)
  }
)

it('continues an Antigravity terminal once on A after an early quota return, including after reopen with old stop', async () => {
  vi.spyOn(shellEnvironment, 'hostShellEnvironmentRevision').mockReturnValue(0)
  const day = 24 * HOUR
  const end = NOW + 4 * day
  const refusedAt = NOW - 48 * HOUR
  const readingAt = NOW - 24 * HOUR
  const reading = {
    provider: 'antigravity' as const,
    session: {
      id: 'gemini-5h',
      name: 'Gemini · 5h',
      group: 'Gemini',
      usedPercent: 0,
      windowMinutes: 300,
      resetsAt: readingAt + 5 * HOUR,
      resetDescription: null
    },
    weekly: {
      id: 'gemini-weekly',
      name: 'Gemini · Weekly',
      group: 'Gemini',
      usedPercent: 64,
      windowMinutes: 10_080,
      resetsAt: end,
      resetDescription: null
    },
    buckets: [
      {
        id: 'gemini-5h',
        name: 'Gemini · 5h',
        group: 'Gemini',
        usedPercent: 0,
        windowMinutes: 300,
        resetsAt: readingAt + 5 * HOUR,
        resetDescription: null
      },
      {
        id: 'gemini-weekly',
        name: 'Gemini · Weekly',
        group: 'Gemini',
        usedPercent: 64,
        windowMinutes: 10_080,
        resetsAt: end,
        resetDescription: null
      }
    ],
    updatedAt: readingAt,
    error: null,
    status: 'ok' as const
  }

  const h1 = await setup({
    provider: 'antigravity',
    order: ['a', 'b'],
    host: 'b',
    spent: [],
    accounts: ['b'],
    agyReadings: { a: reading }
  })
  h1.noteOffHostLimit('a', end, NOW, 'gemini', { resetsAt: end }, refusedAt)
  const savedCd = h1.settings().accountCooldowns?.antigravity
  const savedFb = h1.settings().accountFallbackCooldowns?.antigravity
  expect(await h1.stop(0)).toEqual(MOVED)
  expect([h1.hostAccount(), h1.paneAccount(0)]).toEqual(['a', 'a'])
  expect(h1.switchSpy).toHaveBeenCalledTimes(1)

  const h2 = await setup({
    provider: 'antigravity',
    order: ['a', 'b'],
    host: 'b',
    spent: [],
    paneCount: 2,
    accounts: ['a', 'b'],
    startedAt: [refusedAt, NOW - 1000],
    resets: [end, end + day],
    extraCd: savedCd,
    extraFb: savedFb,
    agyReadings: { a: reading }
  })
  // Reopened terminal reports A's old stop with its old timestamp before B hits its limit.
  await h2.stop(0)
  expect(h2.noteOffHostLimit).toHaveBeenCalledWith(
    'a',
    end,
    NOW,
    'gemini',
    expect.objectContaining({ resetsAt: end }),
    refusedAt
  )
  expect(await h2.stop(1)).toEqual(MOVED)
  expect([h2.hostAccount(), h2.paneAccount(1)]).toEqual(['a', 'a'])
  expect(h2.switchSpy).toHaveBeenCalledTimes(1)
})

it('keeps burst Antigravity terminal refusals under 60 s blocked until a reading after 61 s, then re-blocks at 70 s', async () => {
  vi.spyOn(shellEnvironment, 'hostShellEnvironmentRevision').mockReturnValue(0)
  let now = NOW
  const setNow = (at: number) => {
    now = at
    vi.setSystemTime(at)
  }
  const end = NOW + 96 * HOUR
  const waitMsg = (ms: number) => {
    const s = Math.round(ms / 1000)
    return `Individual quota reached. Resets in ${Math.floor(s / 3600)}h${Math.floor((s % 3600) / 60)}m${s % 60}s.`
  }
  const mkReading = (updatedAt: number) => {
    const session = {
      id: 'gemini-5h',
      name: 'Gemini · 5h',
      group: 'Gemini',
      usedPercent: 0,
      windowMinutes: 300,
      resetsAt: updatedAt + 5 * HOUR,
      resetDescription: null
    }
    const weekly = {
      id: 'gemini-weekly',
      name: 'Gemini · Weekly',
      group: 'Gemini',
      usedPercent: 64,
      windowMinutes: 10_080,
      resetsAt: end,
      resetDescription: null
    }
    return {
      provider: 'antigravity' as const,
      session,
      weekly,
      buckets: [session, weekly],
      updatedAt,
      error: null,
      status: 'ok' as const
    }
  }
  const h = await setup({
    provider: 'antigravity',
    order: ['a', 'b'],
    host: 'b',
    spent: [],
    paneCount: 6,
    accounts: ['a', 'a', 'a', 'b', 'a', 'b'],
    startedAt: [NOW, NOW, NOW, NOW, NOW, NOW],
    agyReadings: {},
    now: () => now
  })

  expect(await h.stop(0, 0, false, waitMsg(end - now))).toEqual(MOVED)
  const initialFb = h.settings().accountFallbackCooldowns?.antigravity?.['v1:m:a:a.gemini']
  expect(initialFb).toBeDefined()

  await h.setAgyReading('a', mkReading(NOW + 1))
  setNow(NOW + 2_000)
  const savesBefore2 = h.saves()
  expect(await h.stop(1, 2_000, false, waitMsg(end - now))).toEqual(MOVED)
  expect(h.saves()).toBe(savesBefore2)
  expect(h.settings().accountFallbackCooldowns?.antigravity?.['v1:m:a:a.gemini']).toBe(initialFb)
  expect(await h.stop(3, 2_000, false, waitMsg(8_000))).toMatchObject({ outcome: 'unmoved' })
  expect(h.hostAccount()).toBe('b')

  await h.setAgyReading('a', mkReading(NOW + 30_000))
  setNow(NOW + 59_000)
  const savesBefore59 = h.saves()
  expect(await h.stop(2, 59_000, false, waitMsg(end - now))).toEqual(MOVED)
  expect(h.saves()).toBe(savesBefore59)
  expect(h.settings().accountFallbackCooldowns?.antigravity?.['v1:m:a:a.gemini']).toBe(initialFb)
  expect(await h.stop(3, 59_000, false, waitMsg(2_000))).toMatchObject({ outcome: 'unmoved' })
  expect(h.hostAccount()).toBe('b')

  await h.setAgyReading('a', mkReading(NOW + 61_001))
  setNow(NOW + 62_000)
  expect(await h.stop(3, 62_000, false, waitMsg(6_000))).toEqual(MOVED)
  expect([h.hostAccount(), h.paneAccount(3)]).toEqual(['a', 'a'])

  setNow(NOW + 70_000)
  expect(await h.stop(4, 70_000, false, waitMsg(end - now))).toEqual(MOVED)
  expect([h.hostAccount(), h.paneAccount(4)]).toEqual(['b', 'b'])
  expect(h.settings().accountFallbackCooldowns?.antigravity?.['v1:m:a:a.gemini']).toBeGreaterThan(
    initialFb!
  )
  setNow(NOW + 71_000)
  expect(await h.stop(5, 71_000, false, waitMsg(end - now))).toMatchObject({ outcome: 'unmoved' })
  expect(h.hostAccount()).toBe('b')
})
