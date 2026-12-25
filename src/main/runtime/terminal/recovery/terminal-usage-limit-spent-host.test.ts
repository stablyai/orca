// @orca-isolated-worker -- Isolates installed Claude profile router, fake app paths, and AGY_HOST_SELECTION.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { automaticAccountSwitchAfter } from '../../../../shared/settings/host-owned-settings'
import { AGY_HOST_SELECTION } from '../../../antigravity/agy-account-selection'
import { agyCooldownKey } from '../../../antigravity/agy-quota-group'
import { antigravityHostAccountHome } from '../../../antigravity/antigravity-host-acp'
import { installClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { claudeStateFile } from '../../../claude-accounts/sign-in/claude-account-folder'
import * as codexHarness from '../../../codex-accounts/runtime-home/runtime-home-service-test-harness'
import * as managedSwitch from '../../../providers/accounts/automatic-account-switch'
import { switchAntigravityAfterLimit } from '../../../providers/accounts/automatic-antigravity-account-switch'
import * as agyFixture from '../../../providers/accounts/automatic-antigravity-account-switch.test-fixture'
import { followAgyHostMove } from '../../../providers/accounts/automatic-antigravity-follow'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import { hostSelectionId } from '../../../providers/accounts/host-account-mutation-queue'
import { switchTargetHold } from '../../agent-session/installation/switch-target-hold'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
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
const UNMOVED = { outcome: 'unmoved' } as const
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
const lastEvent = (name: string) => tracked.findLast((e) => e.event === name)?.props
const reasonOf = (out: detect.TerminalLimitSwitchOutcome | null) =>
  out && 'reasonText' in out ? (out.reasonText ?? '') : ''
const activePatch = (p: 'claude' | 'codex', id: string): Partial<GlobalSettings> =>
  p === 'claude'
    ? {
        activeClaudeManagedAccountId: id,
        activeClaudeManagedAccountIdsByRuntime: { host: id, wsl: {} }
      }
    : {
        activeCodexManagedAccountId: id,
        activeCodexManagedAccountIdsByRuntime: { host: id, wsl: {} }
      }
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

async function setup(o: {
  provider: 'claude' | 'codex' | 'antigravity'
  order?: readonly string[]
  host?: string | null
  paneCount?: number
  accounts?: readonly string[]
  models?: readonly string[]
  resets?: readonly number[]
  noReset?: boolean
  spent?: readonly string[]
  extraCd?: Record<string, number>
  launchEnv?: NodeJS.ProcessEnv
  resumes?: boolean
  cannotFollow?: boolean
  onSelect?: () => Promise<void> | void
  onSwitchStart?: () => Promise<void> | void
  onMoveCheck?: () => Promise<void> | void
}) {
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

  const getSettings = () => settings
  const updateSettings = (p: Partial<GlobalSettings>) => {
    settings = { ...settings, ...p }
  }
  const store = { getSettings, updateSettings }
  const now = () => NOW
  const isEnabled = () => settings.automaticAccountSwitching === true
  const cd = Object.fromEntries(
    spent.map((id) => [isAgy ? agyCooldownKey(id, 'gemini') : `v1:m:${id}:all`, B_CD])
  )
  if (isAgy) {
    agy = await agyFixture.createAgyHarness(root, {
      selectedAccountId: host ?? undefined,
      accounts: order.map((id, i) => agyFixture.storedAccount(id, AGY_CREDS[i]!)),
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

  const at = (i: number) => NOW - 1000 + i * 5
  const n = o.paneCount ?? 1
  const paneAccts = new Map<string, string | null | undefined>()
  const rows = new Map<string, ReturnType<typeof makeRow>>()
  const failure = {
    claude: { error: 'rate_limit', message: "You've hit your limit · resets 8pm (UTC)" },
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
      o.resets?.[i] !== undefined ? { ...failure, resetsAt: o.resets[i] } : failure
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
  const mover = new AutomaticPaneMover({
    isSwitchingEnabled: isEnabled,
    continuesAfterUsageLimit: () => true,
    phaseOf: () => 'done',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: async (ptyId, _s, stillCurrent, beforeStop) => {
      if (!(await stillCurrent()) || !beforeStop(makePty(ptyId))) {
        return { ok: false, reason: 'busy' }
      }
      const nextId = `${ptyId}-next`
      const i = panes.findIndex((p) => p.pty.ptyId === ptyId)
      panes[i] = { ...panes[i]!, pty: makePty(nextId) }
      return { ok: true, ptyId: nextId, followupAccepted: Promise.resolve(true) }
    }
  })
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
        rateLimits: null,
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
    after: () => automaticAccountSwitchAfter(settings, provider),
    idle: () => true,
    stateKey: () => 'k',
    targetHold: switchTargetHold(
      provider,
      getSettings,
      () => null,
      isAgy ? undefined : hostAccount
    ),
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
    isSwitchingEnabled: isEnabled,
    adapters: () => new Map([[provider, adapter]]),
    paneMover: () => mover,
    hostLaunchHome: hostHome,
    readHookRow: (k) => rows.get(k) ?? null,
    phaseOf: () => 'done',
    readCooldowns: (p) => settings.accountCooldowns?.[p],
    now
  })
  return {
    switchSpy,
    noteOffHostLimit,
    hostAccount,
    settings: getSettings,
    setSettings: updateSettings,
    paneAccount: (i = 0) => paneAccts.get(panes[i]!.pty.ptyId),
    stop: (i = 0) => {
      trigger.observe(movedToDone({ paneKey: panes[i]!.paneKey }))
      return Promise.resolve(trigger.awaitLimitSwitch(panes[i]!.paneKey, at(i)))
    }
  }
}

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
  it('does not infer a common blocker from a spent and a paused alternative', async () => {
    const h = await setup({ provider: 'codex', host: 'a', spent: ['b'] })
    h.setSettings({ pausedAccounts: { codex: ['c'] } })
    expect(reasonOf(await h.stop())).toBe("Couldn't switch accounts.")
  })

  it('advances B->C across all providers, wraps order, reports no room, and records hop 0', async () => {
    for (const provider of ['claude', 'codex', 'antigravity'] as const) {
      const h = await setup({ provider })
      expect(await h.stop()).toEqual(MOVED)
      expect([h.hostAccount(), h.paneAccount()]).toEqual(['c', 'c'])
      expect(h.noteOffHostLimit).toHaveBeenCalledTimes(1)
      const cd = h.settings().accountCooldowns?.[provider]
      if (provider === 'antigravity') {
        expect(cd).toEqual({
          [agyCooldownKey('a', 'gemini')]: NOW - 1000 + 2 * HOUR,
          [agyCooldownKey('b', 'gemini')]: B_CD
        })
        expect(lastEvent('automatic_account_switch_attempt')).toMatchObject({
          outcome: 'moved',
          onward: false,
          hop: 0
        })
        expect(lastEvent('automatic_account_switch_continued')).toMatchObject({
          hop: 0,
          result: 'turn_started'
        })
      } else {
        expect(cd).toEqual({
          'v1:m:a:all': provider === 'claude' ? Date.UTC(2026, 11, 24, 20, 0, 0) : A_RESET,
          'v1:m:b:all': B_CD
        })
      }

      const empty = await setup({ provider, spent: ['b', 'c'] })
      expect(reasonOf(await empty.stop())).toBe('Another account is out of usage.')
      expect(empty.hostAccount()).toBe('b')
      if (provider === 'antigravity') {
        expect(lastEvent('automatic_account_switch_attempt')).toMatchObject({
          outcome: 'skipped',
          skip_reason: 'all-cooling-down',
          onward: false,
          hop: 0
        })
      }
    }
    const wrap = await setup({ provider: 'claude', order: ['a', 'd', 'b', 'c'], spent: ['b', 'c'] })
    expect(await wrap.stop()).toEqual(MOVED)
    expect(wrap.hostAccount()).toBe('d')
  })

  it.each([10, 64, 65, 100])(
    'attempts each of %i simultaneous Antigravity stops once when all accounts are spent',
    async (paneCount) => {
      const h = await setup({
        provider: 'antigravity',
        order: ['a', 'b', 'c', 'd'],
        spent: ['b', 'c', 'd'],
        paneCount
      })
      const results = await Promise.all(Array.from({ length: paneCount }, (_, i) => h.stop(i)))
      expect(h.switchSpy).toHaveBeenCalledTimes(paneCount)
      if (paneCount <= 64) {
        expect(results.filter(reasonOf)).toHaveLength(paneCount)
      }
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

  it('join rules isolate scopes, avoid stranding peers on host A, and record limits on B itself', async () => {
    const gate = Promise.withResolvers<void>()
    const h = await setup({
      provider: 'claude',
      paneCount: 2,
      accounts: ['a', 'b'],
      models: ['claude-fable-5-2', 'claude-opus-5-6'],
      extraCd: { 'v1:m:c:c.fableWeekly': B_CD },
      onSwitchStart: () => gate.promise
    })
    const [rFable, rOpus] = await staggerTwo(h, gate)
    expect(reasonOf(rFable)).toContain('out of usage')
    expect(rOpus).toEqual(MOVED)
    expect([h.hostAccount(), h.paneAccount(1)]).toEqual(['c', 'c'])

    const hostAGate = Promise.withResolvers<void>()
    const hostA = await setup({
      provider: 'claude',
      order: ['a', 'c', 'd'],
      host: 'a',
      spent: [],
      paneCount: 2,
      models: ['claude-opus-5-6', 'claude-fable-5-2'],
      extraCd: { 'v1:m:c:c.fableWeekly': B_CD },
      onSwitchStart: () => hostAGate.promise,
      onMoveCheck: async () => {
        await tick()
        await hostA.switchSpy.mock.results[1]?.value
      }
    })
    expect(await staggerTwo(hostA, hostAGate)).toEqual([MOVED, UNMOVED])
    expect([hostA.hostAccount(), hostA.paneAccount(0), hostA.paneAccount(1)]).toEqual([
      'c',
      'c',
      'a'
    ])

    const bGate = Promise.withResolvers<void>()
    const bLater = NOW + 5 * HOUR
    const onB = await setup({
      provider: 'codex',
      order: ['a', 'b', 'c', 'd'],
      host: 'b',
      spent: ['b', 'c', 'd'],
      paneCount: 2,
      accounts: ['a', 'b'],
      resets: [A_RESET, bLater],
      onSwitchStart: () => bGate.promise
    })
    const [rOff, rOnB] = await staggerTwo(onB, bGate)
    expect([reasonOf(rOff), reasonOf(rOnB)].every((t) => t.includes('out of usage'))).toBe(true)
    expect(onB.settings().accountCooldowns?.codex?.['v1:m:b:all']).toBe(bLater)
  })

  it('manual pick moves terminal to D on normal and spent-host selections; disabling and guards stay unmoved', async () => {
    for (const host of ['a', 'b'] as const) {
      const h = await setup({
        provider: 'claude',
        order: ['a', 'b', 'c', 'd'],
        host,
        spent: host === 'b' ? ['b'] : [],
        onSelect: () =>
          h.setSettings({
            ...activePatch('claude', 'd'),
            automaticAccountSwitchFloors: { claude: NOW }
          })
      })
      expect(await h.stop()).toEqual(MOVED)
      expect([h.hostAccount(), h.paneAccount()]).toEqual(['d', 'd'])
    }
    const disabled = await setup({
      provider: 'claude',
      onSelect: () => disabled.setSettings({ automaticAccountSwitching: false })
    })
    expect(await disabled.stop()).toEqual(UNMOVED)
    expect(disabled.hostAccount()).toBe('b')

    const apiKey = await setup({ provider: 'claude', launchEnv: { ANTHROPIC_API_KEY: 'sk-test' } })
    expect(await apiKey.stop()).toEqual({
      ...UNMOVED,
      reasonText: "This login can't switch accounts."
    })
    expect(apiKey.switchSpy).toHaveBeenCalledTimes(2)
    expect(apiKey.hostAccount()).toBe('b')

    for (const o of [
      { provider: 'claude' as const, cannotFollow: true },
      { provider: 'codex' as const, resumes: false },
      { provider: 'antigravity' as const, host: null, order: [] satisfies string[] }
    ]) {
      const h = await setup(o)
      expect(await h.stop()).toEqual(UNMOVED)
      expect(h.switchSpy).not.toHaveBeenCalled()
    }
  })
})
