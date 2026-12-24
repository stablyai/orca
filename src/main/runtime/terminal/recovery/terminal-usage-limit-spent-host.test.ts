// @orca-isolated-worker -- Isolates installed Claude profile router, fake app paths, and AGY_HOST_SELECTION.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type {
  ClaudeManagedAccount,
  CodexManagedAccount
} from '../../../../shared/agent-accounts/managed-account-types'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import {
  automaticAccountSwitchAfter,
  type AutomaticAccountSwitchSettings
} from '../../../../shared/settings/host-owned-settings'
import { agyCooldownKey } from '../../../antigravity/agy-quota-group'
import { installClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { claudeStateFile } from '../../../claude-accounts/sign-in/claude-account-folder'
import {
  createManagedAuth,
  encodeJwtPart
} from '../../../codex-accounts/runtime-home/runtime-home-service-test-harness'
import {
  MANAGED_ACCOUNT_LANES,
  switchAccountAfterLimit
} from '../../../providers/accounts/automatic-account-switch'
import {
  DESTINATION,
  FOURTH,
  SOURCE,
  storedAccount,
  THIRD
} from '../../../providers/accounts/automatic-antigravity-account-switch.test-fixture'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import { hostSelectionId } from '../../../providers/accounts/host-account-mutation-queue'
import { switchTargetHold } from '../../agent-session/installation/switch-target-hold'
import { unrefTimer } from '../../construction/orca-runtime-terminal-worker-restart-resume'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { createRootDispatch } from '../../orchestration/db/root-dispatch-test-fixture'
import { TerminalWorkerTurnStops } from '../../orchestration/workers/turn-stops/terminal-worker-turn-stops'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import { offHostLimitRecorder } from './terminal-usage-limit-cooldown'
import {
  detectClaudeTerminalUsageLimit,
  detectCodexTerminalUsageLimit
} from './terminal-usage-limit-detect'
import { makePty, makeRow, movedToDone, PANE_KEY } from './terminal-usage-limit.test-fixture'
import { TerminalUsageLimit } from './terminal-usage-limit'
import {
  A_RESETS_AT,
  B_COOLDOWN,
  cleanupSpentHostHarnesses,
  makeSpentHostTempDir,
  setupAgyTerminalHarness,
  SPENT_HOST_HOUR as HOUR,
  SPENT_HOST_NOW as NOW
} from './terminal-usage-limit-spent-host.test-fixture'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  cleanupSpentHostHarnesses()
})

function writeClaudeLogin(home: string, userHome: string, id: string, signedIn: boolean): void {
  mkdirSync(home, { recursive: true })
  const oauthAccount = { emailAddress: `${id}@example.invalid`, organizationUuid: `org-${id}` }
  writeFileSync(claudeStateFile(home, userHome), JSON.stringify({ oauthAccount }))
  if (signedIn) {
    writeFileSync(
      join(home, '.credentials.json'),
      JSON.stringify({
        claudeAiOauth: {
          accessToken: `tok-${id}`,
          refreshToken: `ref-${id}`,
          expiresAt: NOW + HOUR,
          refreshTokenExpiresAt: NOW + 24 * HOUR
        }
      })
    )
  }
}

function codexSubscription(id: string): string {
  const idToken = [
    encodeJwtPart({ alg: 'none', typ: 'JWT' }),
    encodeJwtPart({
      email: `${id}@example.invalid`,
      'https://api.openai.com/auth': { workspace_account_id: `ws-${id}` }
    }),
    ''
  ].join('.')
  return JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      account_id: `provider-${id}`,
      access_token: 'fixture-access',
      refresh_token: 'fixture-refresh',
      id_token: idToken
    }
  })
}

const activePatch = (provider: 'claude' | 'codex', id: string): Partial<GlobalSettings> =>
  provider === 'claude'
    ? {
        activeClaudeManagedAccountId: id,
        activeClaudeManagedAccountIdsByRuntime: { host: id, wsl: {} }
      }
    : {
        activeCodexManagedAccountId: id,
        activeCodexManagedAccountIdsByRuntime: { host: id, wsl: {} }
      }

function setupManagedHarness(options: {
  provider: 'claude' | 'codex'
  order: readonly string[]
  host: string
  paneCount?: number
  paneAccount?: string
  spentIds?: readonly string[]
  unsignedInIds?: readonly string[]
  launchEnv?: NodeJS.ProcessEnv
  resumes?: boolean
  cannotFollow?: boolean
  unsentText?: boolean
  onSelect?: (nextId: string) => Promise<void> | void
  onSwitchStart?: () => Promise<void> | void
}) {
  const { provider, order, host } = options
  const root = makeSpentHostTempDir(`orca-spent-host-${provider}-`)
  installFakeAppEnvironment({ getPath: () => root })
  const cd = Object.fromEntries(
    (options.spentIds ?? [host]).map((id) => [`v1:m:${id}:all`, B_COOLDOWN])
  )
  let settings: GlobalSettings = {
    ...getDefaultSettings(root),
    automaticAccountSwitching: true,
    providerAccountOrder: { [provider]: [...order] },
    accountCooldowns: { [provider]: cd },
    ...activePatch(provider, host)
  }
  const ts = NOW - HOUR
  const created = { createdAt: ts, updatedAt: ts, lastAuthenticatedAt: ts }
  const homes = new Map<string, string>()
  const unsigned = options.unsignedInIds ?? []
  if (provider === 'claude') {
    const router = new ClaudeProfileRouter({
      getSettings: () => settings,
      dataRoot: root,
      userHome: root,
      env: {}
    })
    const claudeManagedAccounts: ClaudeManagedAccount[] = order.map((id) => {
      const home = router.accountHome(id)
      homes.set(id, home)
      writeClaudeLogin(home, root, id, !unsigned.includes(id))
      return {
        id,
        email: `${id}@example.invalid`,
        organizationUuid: `org-${id}`,
        authMethod: 'subscription-oauth',
        managedAuthPath: home,
        ...created
      }
    })
    settings = { ...settings, claudeManagedAccounts }
    installClaudeProfileRouter(router)
  } else {
    const codexManagedAccounts: CodexManagedAccount[] = order.map((id) => {
      const home = createManagedAuth(root, id, unsigned.includes(id) ? '{}' : codexSubscription(id))
      homes.set(id, home)
      return {
        id,
        email: `${id}@example.invalid`,
        managedHomePath: home,
        providerAccountId: `provider-${id}`,
        workspaceAccountId: `ws-${id}`,
        workspaceLabel: null,
        ...created
      }
    })
    settings = {
      ...settings,
      codexManagedAccounts,
      codexShareHistoryAcrossAccounts: options.resumes ?? true
    }
  }

  const store = {
    getSettings: () => settings,
    updateSettings: (patch: Partial<AutomaticAccountSwitchSettings>) => {
      settings = { ...settings, ...patch }
    }
  }
  const paneCount = options.paneCount ?? 1
  const paneAccountId = options.paneAccount ?? order[0]!
  const panes: AutomaticSwitchTerminalPane[] = Array.from({ length: paneCount }, (_, i) => ({
    agent: provider,
    pty: makePty(`pty-${i}`),
    paneKey: paneCount === 1 ? PANE_KEY : `tab-1:leaf-${i + 1}`,
    session: {
      key: 'session_id',
      id: `sess-${i}`,
      transcriptPath: join(homes.get(paneAccountId)!, 'projects', `sess-${i}.jsonl`)
    },
    ...(options.cannotFollow ? { cannotFollow: true } : {})
  }))
  const paneAccounts = new Map<string, string | null | undefined>(
    panes.map((p) => [p.pty.ptyId, paneAccountId])
  )
  const failure =
    provider === 'claude'
      ? { error: 'rate_limit', message: "You've hit your limit · resets 8pm (UTC)" }
      : {
          error: 'usage_limit_exceeded',
          message: "You've hit your usage limit.",
          resetsAt: A_RESETS_AT
        }
  const rows = new Map(
    panes.map((p) => [
      p.paneKey,
      makeRow({
        agentType: provider,
        paneKey: p.paneKey,
        stateStartedAt: NOW - 1000,
        mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: NOW - 1000, failure }
      })
    ])
  )

  const restarted: { ptyId: string; to: string | null; followupPrompt?: string }[] = []
  const markSignedOut = vi.fn()
  const noteOffHostLimit = vi.fn(offHostLimitRecorder(() => store, provider))
  const mover = new AutomaticPaneMover({
    isSwitchingEnabled: () => settings.automaticAccountSwitching === true,
    continuesAfterUsageLimit: () => true,
    phaseOf: () => 'done',
    restartRefusalBeforeStop: () => null,
    readUnsentText: options.unsentText ? async () => true : undefined,
    restartAgentPaneInPlace: async (ptyId, s, stillCurrent, beforeStop) => {
      if (!(await stillCurrent()) || !beforeStop(makePty(ptyId))) {
        return { ok: false, reason: 'busy' }
      }
      const nextId = `${ptyId}-next`
      const idx = panes.findIndex((p) => p.pty.ptyId === ptyId)
      if (idx !== -1) {
        panes[idx] = { ...panes[idx]!, pty: makePty(nextId) }
      }
      restarted.push({
        ptyId,
        to: hostSelectionId(provider, settings),
        followupPrompt: s.followupPrompt
      })
      return { ok: true, ptyId: nextId, followupAccepted: Promise.resolve(true) }
    }
  })

  const select = vi.fn(async (nextId: string, beforeCommit: (stillIdle: () => boolean) => void) => {
    await options.onSelect?.(nextId)
    beforeCommit(() => true)
    settings = { ...settings, ...activePatch(provider, nextId) }
    return { activeAccountId: nextId }
  })
  const hostAccount = () => hostSelectionId(provider, settings)
  const hostHome = () => {
    const id = hostAccount()
    const path = id ? homes.get(id) : undefined
    return path
      ? {
          variable:
            provider === 'claude' ? ('CLAUDE_CONFIG_DIR' as const) : ('CODEX_HOME' as const),
          path
        }
      : null
  }
  const switchSpy = vi.fn<AutomaticSwitchAdapter['switch']>(async (input) => {
    await options.onSwitchStart?.()
    return switchAccountAfterLimit(
      { ...input, provider },
      {
        lane: MANAGED_ACCOUNT_LANES[provider],
        settings: () => settings,
        saveState: (patch) => store.updateSettings(patch),
        rateLimits: null,
        markSignedOut,
        launchEnv: () => options.launchEnv ?? {},
        launchHome: async () => hostHome(),
        hostLaunchHome: async () => hostHome(),
        transcript: async () => undefined,
        canPrepare: () => true,
        select,
        now: () => NOW
      }
    )
  })
  const adapter: AutomaticSwitchAdapter = {
    provider,
    label: provider === 'claude' ? 'Claude' : 'Codex',
    after: () => automaticAccountSwitchAfter(settings, provider),
    idle: () => true,
    stateKey: () => 'k',
    targetHold: switchTargetHold(
      provider,
      () => settings,
      () => null,
      hostAccount
    ),
    switch: switchSpy,
    terminal: {
      agents: [provider],
      resumes: options.resumes ?? true,
      limit: provider === 'claude' ? detectClaudeTerminalUsageLimit : detectCodexTerminalUsageLimit,
      panes: async () => panes,
      paneForKey: (k) => panes.find((p) => p.paneKey === k) ?? null,
      paneAccount: (p) => paneAccounts.get(p.pty.ptyId),
      hostAccount,
      noteOffHostLimit,
      paneStillMoves: () => true,
      noteRestarted: (ptyId, acct) => paneAccounts.set(ptyId, acct)
    }
  }
  const trigger = new TerminalUsageLimit({
    isSwitchingEnabled: () => settings.automaticAccountSwitching === true,
    adapters: () => new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([[provider, adapter]]),
    paneMover: () => mover,
    hostLaunchHome: async () => hostHome(),
    readHookRow: (k) => rows.get(k) ?? null,
    phaseOf: () => 'done',
    readCooldowns: (p) => settings.accountCooldowns?.[p],
    now: () => NOW
  })
  return {
    trigger,
    panes,
    rows,
    restarted,
    switchSpy,
    select,
    markSignedOut,
    noteOffHostLimit,
    settings: () => settings,
    setSettings: (patch: Partial<GlobalSettings>) => {
      settings = { ...settings, ...patch }
    },
    hostAccount,
    paneAccount: (i = 0) => paneAccounts.get(panes[i]!.pty.ptyId),
    stop: (i = 0) => {
      const paneKey = panes[i]!.paneKey
      trigger.observe(movedToDone({ paneKey }))
      return trigger.awaitLimitSwitch(paneKey, NOW - 1000)
    }
  }
}

describe('terminal limit when host is already on a spent account', () => {
  it('Claude: runs real login check, skips unsigned-in account, moves A->C, leaves B unchanged and charges A once', async () => {
    vi.useFakeTimers({ now: NOW })
    const h = setupManagedHarness({
      provider: 'claude',
      order: ['acct-a', 'acct-b', 'acct-unsigned', 'acct-c'],
      host: 'acct-b',
      spentIds: ['acct-b'],
      unsignedInIds: ['acct-unsigned']
    })
    expect(await h.stop()).toEqual({ outcome: 'moved', continued: true })
    expect(h.hostAccount()).toBe('acct-c')
    expect(h.paneAccount()).toBe('acct-c')
    expect(h.restarted).toEqual([
      { ptyId: 'pty-0', to: 'acct-c', followupPrompt: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE }
    ])
    expect(h.noteOffHostLimit).toHaveBeenCalledTimes(1)
    expect(h.markSignedOut).not.toHaveBeenCalled()
    expect(h.settings().accountCooldowns?.claude).toEqual({
      'v1:m:acct-a:all': Date.UTC(2026, 11, 24, 20, 0, 0),
      'v1:m:acct-b:all': B_COOLDOWN
    })
    expect(
      h.settings().claudeManagedAccounts?.find((a) => a.id === 'acct-b')?.signedOutAt
    ).toBeUndefined()
  })

  it('Codex: moves A->C with real selector, leaves B unchanged and charges A once', async () => {
    vi.useFakeTimers({ now: NOW })
    const h = setupManagedHarness({
      provider: 'codex',
      order: ['acct-a', 'acct-b', 'acct-c'],
      host: 'acct-b',
      spentIds: ['acct-b']
    })
    expect(await h.stop()).toEqual({ outcome: 'moved', continued: true })
    expect(h.hostAccount()).toBe('acct-c')
    expect(h.paneAccount()).toBe('acct-c')
    expect(h.noteOffHostLimit).toHaveBeenCalledTimes(1)
    expect(h.markSignedOut).not.toHaveBeenCalled()
    expect(h.settings().accountCooldowns?.codex).toEqual({
      'v1:m:acct-a:all': A_RESETS_AT,
      'v1:m:acct-b:all': B_COOLDOWN
    })
    expect(
      h.settings().codexManagedAccounts?.find((a) => a.id === 'acct-b')?.signedOutAt
    ).toBeUndefined()
  })

  it('Antigravity: follows A, advances B->C via legacy quota onward, leaves B unchanged and charges A once', async () => {
    vi.useFakeTimers({ now: NOW })
    const h = await setupAgyTerminalHarness({
      selectedAccountId: 'b',
      accounts: [
        storedAccount('a', SOURCE),
        storedAccount('b', DESTINATION),
        storedAccount('c', THIRD)
      ],
      spentIds: ['b']
    })
    expect(await h.stop()).toEqual({ outcome: 'moved', continued: true })
    expect(h.agy.vault().selectedAccountId).toBe('c')
    expect(h.paneAccount()).toBe('c')
    expect(h.noteOffHostLimit).toHaveBeenCalledTimes(1)
    expect(h.settings().accountCooldowns?.antigravity).toEqual({
      [agyCooldownKey('a', 'gemini')]: NOW - 1000 + 2 * HOUR,
      [agyCooldownKey('b', 'gemini')]: B_COOLDOWN
    })
    expect(h.agy.vault().accounts.find((a) => a.id === 'b')?.signedOutAt).toBeUndefined()
  })

  it('orders from B and wraps: A, D, B, C picks C first, and wraps past A to D when C is spent', async () => {
    vi.useFakeTimers({ now: NOW })
    const picksC = setupManagedHarness({
      provider: 'claude',
      order: ['acct-a', 'acct-d', 'acct-b', 'acct-c'],
      host: 'acct-b',
      spentIds: ['acct-b']
    })
    expect(await picksC.stop()).toEqual({ outcome: 'moved', continued: true })
    expect(picksC.hostAccount()).toBe('acct-c')
    expect(picksC.paneAccount()).toBe('acct-c')

    const wrapsToD = setupManagedHarness({
      provider: 'claude',
      order: ['acct-a', 'acct-d', 'acct-b', 'acct-c'],
      host: 'acct-b',
      spentIds: ['acct-b', 'acct-c']
    })
    expect(await wrapsToD.stop()).toEqual({ outcome: 'moved', continued: true })
    expect(wrapsToD.hostAccount()).toBe('acct-d')
    expect(wrapsToD.paneAccount()).toBe('acct-d')
  })

  it('returns the selector reason when nothing has room across Claude, Codex, and Antigravity', async () => {
    vi.useFakeTimers({ now: NOW })
    for (const provider of ['claude', 'codex'] as const) {
      const h = setupManagedHarness({
        provider,
        order: ['acct-a', 'acct-b', 'acct-c'],
        host: 'acct-b',
        spentIds: ['acct-b', 'acct-c']
      })
      const outcome = await h.stop()
      expect(outcome?.outcome).toBe('unmoved')
      expect(outcome && 'reasonText' in outcome ? outcome.reasonText : '').toContain('out of usage')
      expect(h.hostAccount()).toBe('acct-b')
      expect(h.noteOffHostLimit).toHaveBeenCalledTimes(1)
      expect(h.settings().accountCooldowns?.[provider]?.['v1:m:acct-b:all']).toBe(B_COOLDOWN)
    }

    const agy = await setupAgyTerminalHarness({
      selectedAccountId: 'b',
      accounts: [
        storedAccount('a', SOURCE),
        storedAccount('b', DESTINATION),
        storedAccount('c', THIRD)
      ],
      spentIds: ['b', 'c']
    })
    const agyOutcome = await agy.stop()
    expect(agyOutcome?.outcome).toBe('unmoved')
    expect(agyOutcome && 'reasonText' in agyOutcome ? agyOutcome.reasonText : '').toContain(
      'out of usage'
    )
    expect(agy.agy.vault().selectedAccountId).toBe('b')
  })

  it('two terminals stopping together share one selection and agree on C (Claude and Antigravity)', async () => {
    vi.useFakeTimers({ now: NOW })
    const gate = Promise.withResolvers<void>()
    const claude = setupManagedHarness({
      provider: 'claude',
      order: ['acct-a', 'acct-b', 'acct-c', 'acct-d'],
      host: 'acct-b',
      paneCount: 2,
      spentIds: ['acct-b'],
      onSwitchStart: () => gate.promise
    })
    const first = claude.stop(0)
    const second = claude.stop(1)
    gate.resolve()
    expect(await Promise.all([first, second])).toEqual([
      { outcome: 'moved', continued: true },
      { outcome: 'moved', continued: true }
    ])
    expect(claude.switchSpy).toHaveBeenCalledTimes(1)
    expect(claude.hostAccount()).toBe('acct-c')
    expect([claude.paneAccount(0), claude.paneAccount(1)]).toEqual(['acct-c', 'acct-c'])

    const agy = await setupAgyTerminalHarness({
      selectedAccountId: 'b',
      accounts: [
        storedAccount('a', SOURCE),
        storedAccount('b', DESTINATION),
        storedAccount('c', THIRD),
        storedAccount('d', FOURTH)
      ],
      spentIds: ['b'],
      paneCount: 2
    })
    expect(await Promise.all([agy.stop(0), agy.stop(1)])).toEqual([
      { outcome: 'moved', continued: true },
      { outcome: 'moved', continued: true }
    ])
    expect(agy.agy.vault().selectedAccountId).toBe('c')
    expect([agy.paneAccount(0), agy.paneAccount(1)]).toEqual(['c', 'c'])
  })

  it('aborts cleanly on manual pick or switching turned off during the selection', async () => {
    vi.useFakeTimers({ now: NOW })
    const manual = setupManagedHarness({
      provider: 'claude',
      order: ['acct-a', 'acct-b', 'acct-c', 'acct-d'],
      host: 'acct-b',
      spentIds: ['acct-b'],
      onSelect: () => {
        manual.setSettings({
          activeClaudeManagedAccountId: 'acct-d',
          activeClaudeManagedAccountIdsByRuntime: { host: 'acct-d', wsl: {} },
          automaticAccountSwitchFloors: { claude: NOW }
        })
      }
    })
    expect(await manual.stop()).toEqual({ outcome: 'unmoved' })
    expect(manual.switchSpy).toHaveBeenCalledTimes(1)
    expect(manual.select).toHaveBeenCalledTimes(1)
    expect(manual.hostAccount()).toBe('acct-d')
    expect(manual.restarted).toEqual([])

    const disabled = setupManagedHarness({
      provider: 'claude',
      order: ['acct-a', 'acct-b', 'acct-c'],
      host: 'acct-b',
      spentIds: ['acct-b'],
      onSelect: () => {
        disabled.setSettings({ automaticAccountSwitching: false })
      }
    })
    expect(await disabled.stop()).toEqual({ outcome: 'unmoved' })
    expect(disabled.switchSpy).toHaveBeenCalledTimes(1)
    expect(disabled.select).toHaveBeenCalledTimes(1)
    expect(disabled.hostAccount()).toBe('acct-b')
    expect(disabled.restarted).toEqual([])
  })

  it('honors Claude API-key env, cannotFollow, resumes=false, unknown Antigravity host, and preserves unsent text', async () => {
    vi.useFakeTimers({ now: NOW })
    const apiKey = setupManagedHarness({
      provider: 'claude',
      order: ['acct-a', 'acct-b', 'acct-c'],
      host: 'acct-b',
      spentIds: ['acct-b'],
      launchEnv: { ANTHROPIC_API_KEY: 'sk-ant-test' }
    })
    expect(await apiKey.stop()).toEqual({ outcome: 'unmoved' })
    expect(apiKey.switchSpy).toHaveBeenCalledTimes(1)
    expect(apiKey.hostAccount()).toBe('acct-b')
    expect(apiKey.restarted).toEqual([])

    const cannotFollow = setupManagedHarness({
      provider: 'claude',
      order: ['acct-a', 'acct-b', 'acct-c'],
      host: 'acct-b',
      spentIds: ['acct-b'],
      cannotFollow: true
    })
    expect(await cannotFollow.stop()).toEqual({ outcome: 'unmoved' })
    expect(cannotFollow.switchSpy).not.toHaveBeenCalled()
    expect(cannotFollow.hostAccount()).toBe('acct-b')

    const noResumes = setupManagedHarness({
      provider: 'codex',
      order: ['acct-a', 'acct-b', 'acct-c'],
      host: 'acct-b',
      spentIds: ['acct-b'],
      resumes: false
    })
    expect(await noResumes.stop()).toEqual({ outcome: 'unmoved' })
    expect(noResumes.switchSpy).not.toHaveBeenCalled()
    expect(noResumes.hostAccount()).toBe('acct-b')

    const unsent = setupManagedHarness({
      provider: 'claude',
      order: ['acct-a', 'acct-b', 'acct-c'],
      host: 'acct-b',
      spentIds: ['acct-b'],
      unsentText: true
    })
    expect(await unsent.stop()).toEqual({
      outcome: 'unmoved',
      reasonText: 'It stayed on this account because its prompt has unsent text.'
    })
    expect(unsent.hostAccount()).toBe('acct-c')
    expect(unsent.restarted).toEqual([])

    // Unknown Antigravity host: targetHold returns null (spent), yet no selection starts.
    const unknownAgy = await setupAgyTerminalHarness({
      selectedAccountId: null,
      accounts: []
    })
    expect(await unknownAgy.stop()).toEqual({ outcome: 'unmoved' })
    expect(unknownAgy.switchSpy).not.toHaveBeenCalled()
  })

  it('worker gets exactly one result: continues silently when C has room, escalates once with reason when none does', async () => {
    vi.useFakeTimers({ now: NOW })
    for (const hasRoom of [true, false]) {
      const h = setupManagedHarness({
        provider: 'codex',
        order: ['acct-a', 'acct-b', 'acct-c'],
        host: 'acct-b',
        spentIds: hasRoom ? ['acct-b'] : ['acct-b', 'acct-c']
      })
      const db = new OrchestrationDb(':memory:')
      const run = db.createRun({
        objective: 'work',
        coordinatorHandle: 'term_coord',
        coordinatorPaneKey: 'tab:coord'
      })
      createRootDispatch(
        db,
        db.createTask({ spec: 'work', runId: run.id }).id,
        'term_worker',
        PANE_KEY
      )
      const stops = new TerminalWorkerTurnStops({
        getDb: () => db,
        getHandle: () => 'term_worker',
        getProcessIncarnation: () => 'pty-0:inc',
        readHookRow: (k) => h.rows.get(k) ?? null,
        setTimer: unrefTimer,
        isWaitingForMail: () => false,
        awaitLimitSwitch: (key, at) => h.trigger.awaitLimitSwitch(key, at),
        classifyLimit: (status, now) => h.trigger.classifyLimit(status, now),
        readScreen: async () => {
          throw new Error('disconnected')
        },
        takeOpenApproval: async () => null,
        markApprovalReported: () => {},
        notify: () => {}
      })
      const switchDone = h.stop()
      await stops.reportRestingPane(PANE_KEY)
      await switchDone
      const mail = db.getUnreadRunMailbox(run.id, 10, ['escalation'])
      if (hasRoom) {
        expect(mail).toHaveLength(0)
        expect(h.hostAccount()).toBe('acct-c')
        expect(h.paneAccount()).toBe('acct-c')
        expect(h.restarted).toHaveLength(1)
      } else {
        expect(mail).toHaveLength(1)
        expect(mail[0]!.body).toContain('All saved Codex accounts are out of usage')
        expect(h.hostAccount()).toBe('acct-b')
      }
      db.close()
    }
  })
})
