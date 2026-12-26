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
import { PANE } from '../../../agent-hooks/server/testing/server.test-fixtures'
import { createClaudeHookGate } from './terminal-usage-limit-gate.test-fixture'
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
    readCooldowns: () => settings.accountCooldowns?.[provider],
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

describe('Claude terminal limit delivery', () => {
  it.each(['prompt first', 'limit first', 'replacement before prompt'])(
    'counts a live Claude limit once with %s',
    async (order) => {
      const g = await createClaudeHookGate()
      try {
        await g.post(PANE, { hook_event_name: 'SessionStart', source: 'startup' })
        await g.post(PANE, { hook_event_name: 'UserPromptSubmit', prompt: 'first' })
        await g.post(PANE, { hook_event_name: 'Stop' })
        const prior = g.detector.latestRow(PANE)!
        const promptId = '11111111-1111-4111-8111-111111111112'
        const prompt = () =>
          g.post(PANE, { hook_event_name: 'UserPromptSubmit', prompt: 'next' }, { promptId })
        const limit = () =>
          g.post(
            PANE,
            {
              hook_event_name: 'StopFailure',
              error: 'rate_limit',
              last_assistant_message: "You've hit your limit · resets 8pm (UTC)"
            },
            { promptId }
          )
        if (order === 'prompt first') {
          await prompt()
        }
        await limit()
        const stopped = g.detector.latestRow(PANE)!
        if (order === 'replacement before prompt') {
          g.launchReplacement(PANE)
          g.trigger.reconcileHydratedPane(PANE)
          await g.accept(PANE)
          expect(g.moves).toEqual(['1:acc-b'])
          return
        }
        if (order === 'limit first') {
          expect(stopped.stateStartedAt).toBe(prior.stateStartedAt)
          expect(stopped.turnEndedAt).toBeGreaterThan(prior.turnEndedAt!)
          await prompt()
        }
        await limit()
        expect(g.moves).toEqual(['1:acc-b'])
        await g.post(PANE, { hook_event_name: 'UserPromptSubmit', prompt: 'new input' })
        await limit()
        expect(g.detector.latestRow(PANE)?.prompt).toBe('new input')
        expect(g.switches).toHaveLength(1)
        await g.accept(PANE)
      } finally {
        g.cleanup()
      }
    }
  )
})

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

it.each(['stop', 'tool work'])(
  'keeps the opened turn after foreign %s and consumes its own end once',
  async (event) => {
    const g = await createClaudeHookGate([PANE], { processless: true })
    try {
      await g.triggerQuotaOnA(PANE)
      await g.followupAndAccept(PANE)
      const expired = 'Login expired · Please run /login'
      const foreign = { oldProcess: true, promptId: '' }
      if (event === 'stop') {
        await g.stopAuth(PANE, expired, foreign)
      } else {
        for (const hook_event_name of ['PreToolUse', 'PostToolUse']) {
          await g.post(
            PANE,
            { hook_event_name, tool_name: 'Read', tool_input: {}, tool_use_id: 'late' },
            foreign
          )
        }
      }
      expect(g.moves).toEqual(['1:acc-b'])
      await g.stopAuth(PANE, expired)
      await g.stopAuth(PANE, expired)
      expect(g.moves).toEqual(['1:acc-b', '1:acc-c'])
    } finally {
      g.cleanup()
    }
  }
)

it.each(['normal end', 'new prompt', 'retired launch', 'restart'])(
  'drops a pending continuation on %s before a late sign-out',
  async (scenario) => {
    const g = await createClaudeHookGate()
    try {
      await g.triggerQuotaOnA(PANE)
      await g.followupAndAccept(PANE)
      if (scenario === 'normal end') {
        await g.post(PANE, { hook_event_name: 'Stop' })
      } else if (scenario === 'new prompt') {
        await g.post(PANE, { hook_event_name: 'UserPromptSubmit', prompt: 'my own work' })
      } else if (scenario === 'retired launch') {
        g.trigger.notePtyExited(g.panes.get(PANE)!.pty.ptyId)
      } else {
        g.trigger.clearPendingOnward()
      }
      expect(g.trigger['pendingOnwardByPane'].size).toBe(0)
      await g.stopAuth(PANE, 'Login expired · Please run /login')
      expect(g.moves).toEqual(['1:acc-b'])
    } finally {
      g.cleanup()
    }
  }
)
