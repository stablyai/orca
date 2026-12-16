import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import {
  formatHandledSwitchWalkEntry,
  mergeAutomaticAccountSwitchHandledCuts,
  nextAutomaticAccountSwitchState,
  parseHandledSwitchWalkEntry,
  readAutomaticAccountSwitchHandledCuts,
  readHandledSwitchRoot,
  type AutomaticAccountSwitchSettings
} from '../../../shared/settings/host-owned-settings'
import { restoreAutomaticSwitchStatePatch } from './automatic-switch-reason'
import { AGY_HOST_SELECTION } from '../../antigravity/agy-account-selection'
import { ANTIGRAVITY_AUTH_ACCOUNT_IDS } from '../../antigravity/agy-usage-limit-accounts'
import { UsageLimitAccountHolds } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-account-hold'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import type { AutomaticSwitchAdapter, AutomaticSwitchProvider } from './automatic-switch-adapter'
import {
  isOnwardSwitchCutEligible,
  isSignedOutContinueBlockedOnHost,
  onwardAdapterMethods
} from './automatic-switch-onward'
import { followAgyHostMove } from './automatic-antigravity-follow'
import { prepareAgyOnwardCut } from './automatic-switch-onward-cuts'
import {
  rememberTerminalOnward,
  resolveTerminalOnwardAccount,
  takeTerminalOnward,
  withTerminalOnwardCut
} from '../../runtime/terminal/recovery/terminal-usage-limit-onward'
import { TerminalUsageLimit } from '../../runtime/terminal/recovery/terminal-usage-limit'
import { installClaudeAccountPins } from '../../claude-accounts/profiles/routing/claude-account-pins'

const NOW = 1_800_000_000_000
const HOUR = 60 * 60_000

const unblockedAdapter: AutomaticSwitchAdapter = {
  provider: 'codex',
  label: 'Codex',
  after: () => 0,
  idle: () => true,
  stateKey: () => '',
  switch: async () => undefined,
  isSignedOutContinueBlocked: () => false
}

function makeUsageLimitAuto(launchAccountId: string) {
  return {
    isEnabled: () => true,
    subscribe: () => () => {},
    isWorkspaceAsleep: () => false,
    launchAccountId: () => launchAccountId,
    automaticSwitchAdapters: new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([
      ['codex', unblockedAdapter]
    ])
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  installClaudeAccountPins(undefined)
})

describe('automatic-switch-onward invariants', () => {
  it("reads a pinned chat's signed-out retry against its pin, not the host's selection", () => {
    const settings = {
      ...getDefaultSettings('/tmp'),
      activeClaudeManagedAccountId: 'host-acct',
      activeClaudeManagedAccountIdsByRuntime: { host: 'host-acct', wsl: {} },
      claudeManagedAccounts: ['host-acct', 'bot-acct'].map((id) => ({
        id,
        email: `${id}@example.test`,
        authMethod: 'subscription-oauth' as const,
        managedAuthPath: '',
        createdAt: 0,
        lastAuthenticatedAt: id === 'host-acct' ? NOW + 5_000 : 0,
        updatedAt: 0
      }))
    }
    const claude = onwardAdapterMethods('claude', () => settings)
    const record = agentSessionRecordFixture({ sessionId: 'chat-1', provider: 'claude' })
    installClaudeAccountPins({
      bot: (ws) => (ws === record.location.workspaceId ? 'bot-acct' : null)
    })
    // The pinned account signed out and has not signed in again, so the chat stays held.
    expect(claude.isSignedOutContinueBlocked?.(record, NOW, 'bot-acct', 'c')).toBe(true)
    // Unpinned, the same chat follows the host's freshly signed-in selection.
    installClaudeAccountPins(undefined)
    expect(claude.isSignedOutContinueBlocked?.(record, NOW, 'bot-acct', 'c')).toBe(false)
  })

  it('holds a pinned chat whose receipt names no account until its pin signs in again', () => {
    const settings = {
      ...getDefaultSettings('/tmp'),
      activeClaudeManagedAccountId: 'host-acct',
      // The host floor moved past the sign-out, which frees an unpinned chat's retry.
      automaticAccountSwitching: true,
      automaticAccountSwitchFloors: { claude: NOW + 1_000 },
      claudeManagedAccounts: ['host-acct', 'bot-acct'].map((id) => ({
        id,
        email: `${id}@example.test`,
        authMethod: 'subscription-oauth' as const,
        managedAuthPath: '',
        createdAt: 0,
        lastAuthenticatedAt: 0,
        updatedAt: 0
      }))
    }
    const claude = onwardAdapterMethods('claude', () => settings)
    const record = agentSessionRecordFixture({ sessionId: 'chat-1', provider: 'claude' })
    expect(claude.isSignedOutContinueBlocked?.(record, NOW, undefined, 'c')).toBe(false)
    installClaudeAccountPins({
      bot: (ws) => (ws === record.location.workspaceId ? 'bot-acct' : null)
    })
    expect(claude.isSignedOutContinueBlocked?.(record, NOW, undefined, 'c')).toBe(true)
  })

  it('fails closed on undefined selection and disabled switching, normalizes antigravity boot IDs, and strips enterprise prefix for updatedAt', () => {
    const disabledSettings: AutomaticAccountSwitchSettings = {}
    expect(
      isSignedOutContinueBlockedOnHost(
        disabledSettings,
        'antigravity',
        undefined,
        0,
        NOW,
        'acct-b',
        'c'
      )
    ).toBe(true)
    expect(
      isSignedOutContinueBlockedOnHost(disabledSettings, 'codex', 'acct-b', 0, NOW, undefined, 'c')
    ).toBe(true)

    const stoppedSettings: AutomaticAccountSwitchSettings = {
      automaticAccountSwitchFloors: { codex: NOW - 10_000 },
      automaticAccountSwitchHandledCuts: { codex: ['c', 'c:out:acct-b', 'c:stop'] }
    }
    expect(
      isSignedOutContinueBlockedOnHost(stoppedSettings, 'codex', 'acct-c', 0, NOW, undefined, 'c')
    ).toBe(true)
    const hop3DestinationSettings: AutomaticAccountSwitchSettings = {
      automaticAccountSwitchFloors: { codex: NOW - 10_000 },
      automaticAccountSwitchHandledCuts: {
        codex: ['c', 'c:out:acct-b', 'c:out:acct-c', 'c:out:acct-d']
      }
    }
    expect(
      isSignedOutContinueBlockedOnHost(
        hop3DestinationSettings,
        'codex',
        'acct-e',
        0,
        NOW,
        undefined,
        'c'
      )
    ).toBe(false)

    const updatedAt = vi
      .spyOn(AGY_HOST_SELECTION, 'updatedAt')
      .mockImplementation((id) => (id === 'acct-b' ? NOW + 5_000 : undefined))
    const baseSettings = getDefaultSettings('/tmp')
    const agyEnterprise = onwardAdapterMethods(
      'antigravity',
      () => baseSettings,
      () => `${ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthBusiness}:acct-b`
    )
    const record = agentSessionRecordFixture({
      sessionId: 'chat-1',
      provider: 'antigravity'
    })
    expect(
      agyEnterprise.isSignedOutContinueBlocked?.(
        record,
        NOW,
        `${ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthBusiness}:acct-b`,
        'c'
      )
    ).toBe(false)
    expect(updatedAt).toHaveBeenCalledWith('acct-b')

    const agyDirect = onwardAdapterMethods(
      'antigravity',
      () => baseSettings,
      () => ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthPersonal
    )
    expect(
      agyDirect.isSignedOutContinueBlocked?.(
        record,
        NOW,
        `${ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthPersonal}:boot:oldboot:1`,
        'c'
      )
    ).toBe(true)
  })

  it('frees signed-out holds on re-sign-in to B and B->C after start refusal, while keeping A held if returning to A', async () => {
    const homeA: AgentSessionAccountHome = { variable: 'CODEX_HOME', path: '/a' }
    const homeB: AgentSessionAccountHome = { variable: 'CODEX_HOME', path: '/b' }
    const homeC: AgentSessionAccountHome = { variable: 'CODEX_HOME', path: '/c' }
    const cut = {
      turnItemId: 'turn-1',
      resetsAt: NOW + 2 * HOUR,
      fence: 1,
      turnEndedAt: NOW - 10_000,
      signedOut: { at: NOW - 5_000, fence: 2 }
    }

    // (a) B launched at fence 2, failed notSignedIn, then user re-signs in to B.
    const holdsA = new UsageLimitAccountHolds()
    holdsA.beginPass(NOW)
    const recordB = agentSessionRecordFixture({
      sessionId: 'chat-1',
      provider: 'codex',
      accountHome: homeB,
      launchedAccount: { fence: 2, accountHome: homeB, accountId: 'acct-b' }
    })
    await holdsA.attribute(
      'chat-1',
      {
        store: { getRecord: () => recordB },
        launchAccountHome: async () => homeB,
        usageLimitAutoContinue: makeUsageLimitAuto('acct-b')
      },
      cut,
      NOW
    )
    expect(holdsA.verdict('chat-1', cut, NOW).resetsAt).toBe(NOW)
    expect(holdsA.ready('chat-1', cut, NOW + 15_000)).toBe(true)

    // (b) Start refusal on B (launchedAccount still at fence 1 = A), then switch to C frees immediately.
    const holdsB = new UsageLimitAccountHolds()
    holdsB.beginPass(NOW)
    const recordRefused = agentSessionRecordFixture({
      sessionId: 'chat-1',
      provider: 'codex',
      accountHome: homeA,
      launchedAccount: { fence: 1, accountHome: homeA, accountId: 'acct-a' }
    })
    await holdsB.attribute(
      'chat-1',
      {
        store: { getRecord: () => recordRefused },
        launchAccountHome: async () => homeC,
        usageLimitAutoContinue: makeUsageLimitAuto('acct-c')
      },
      cut,
      NOW
    )
    expect(holdsB.verdict('chat-1', cut, NOW).resetsAt).toBe(NOW)
    expect(holdsB.ready('chat-1', cut, NOW + 15_000)).toBe(true)

    // (c) Start refusal on B, user switches back to A -> stays held on A's resetsAt.
    const holdsC = new UsageLimitAccountHolds()
    holdsC.beginPass(NOW)
    await holdsC.attribute(
      'chat-1',
      {
        store: { getRecord: () => recordRefused },
        launchAccountHome: async () => homeA,
        usageLimitAutoContinue: makeUsageLimitAuto('acct-a')
      },
      cut,
      NOW
    )
    expect(holdsC.verdict('chat-1', cut, NOW).resetsAt).toBe(NOW + 2 * HOUR)
    expect(holdsC.ready('chat-1', cut, NOW + 15_000)).toBe(false)
  })

  it('tracks terminal replacement sign-in refusal through TerminalUsageLimit without retrying on timeout/ambiguous/success', async () => {
    const map = new Map()
    const orig = { chain: 0, turnItemId: 't1', turnEndedAt: NOW - 1_000, resetsAt: NOW + HOUR }
    const pane = {
      agent: 'codex' as const,
      paneKey: 'tab:leaf',
      pty: { ptyId: 'pty-b', incarnationId: 'inc-2' },
      session: null
    }
    const terminal = {
      agents: ['codex'] as const,
      resumes: true,
      hostAccount: () => 'b',
      panes: async () => [],
      paneForKey: () => pane,
      paneAccount: () => 'b'
    }
    rememberTerminalOnward(
      map,
      'tab:leaf',
      'codex',
      terminal,
      { ptyId: 'pty-a', incarnationId: 'inc-1' },
      'a',
      orig
    )
    const row = {
      paneKey: 'tab:leaf',
      agentType: 'codex' as const,
      state: 'done' as const,
      stateStartedAt: NOW + 500,
      prompt: '',
      mainAgent: {
        state: 'done' as const,
        stateStartedAt: NOW + 500,
        outcome: 'failure' as const,
        failure: { error: 'unauthorized' }
      }
    }
    const onward = takeTerminalOnward(map, 'tab:leaf', row, { ...unblockedAdapter, terminal })
    expect(onward).toMatchObject({
      provider: 'codex',
      ptyId: 'pty-b',
      incarnationId: 'inc-2',
      accountId: 'b',
      signedOutAt: NOW + 500
    })
    const onwardAccount = vi.fn(() => 'b')
    expect(
      resolveTerminalOnwardAccount(
        onward!,
        { onwardAccount },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub only reads pty.ptyId and pty.incarnationId
        pane as never,
        'b'
      )
    ).toBe('b')
    expect(onwardAccount).toHaveBeenCalledWith(onward!.cutId, undefined, 'b')
    const cut = withTerminalOnwardCut(
      { id: 'terminal:tab:leaf', cut: orig, home: { variable: 'CODEX_HOME', path: '/tmp/a' } },
      orig,
      onward!,
      'b'
    )
    expect(cut.record).toBeUndefined()
    expect(cut.onward).toEqual({ accountId: 'b', signedOutAt: NOW + 500 })
    // Ambiguous turn-end, untyped exit, or accepted work clears pending onward without retrying.
    for (const badRow of [
      { ...row, turnEndDisposition: 'ambiguous' as const },
      { ...row, mainAgent: { ...row.mainAgent, failure: { error: 'timeout' } } },
      {
        ...row,
        mainAgent: {
          state: 'done' as const,
          stateStartedAt: NOW + 600,
          outcome: 'success' as const
        }
      }
    ]) {
      rememberTerminalOnward(
        map,
        'tab:leaf',
        'codex',
        terminal,
        { ptyId: 'pty-a', incarnationId: 'inc-1' },
        'a',
        orig
      )
      expect(
        takeTerminalOnward(map, 'tab:leaf', badRow, { ...unblockedAdapter, terminal })
      ).toBeNull()
      expect(map.size).toBe(0)
    }
    // Same sourceAccountId is never armed for onward hop.
    rememberTerminalOnward(
      map,
      'tab:leaf',
      'codex',
      terminal,
      { ptyId: 'pty-a', incarnationId: 'inc-1' },
      'b',
      orig
    )
    expect(map.size).toBe(0)
    // End-to-end through TerminalUsageLimit.observe(): continued: false never arms onward hop.
    let hookRow = {
      ...row,
      stateStartedAt: NOW,
      mainAgent: {
        state: 'done' as const,
        stateStartedAt: NOW,
        outcome: 'failure' as const,
        failure: { error: 'usage_limit' }
      }
    }
    let activeHost = 'a'
    let currentPane = { ...pane, pty: { ptyId: 'pty-a', incarnationId: 'inc-1' } }
    const switchFn = vi.fn<AutomaticSwitchAdapter['switch']>(async () => {
      activeHost = activeHost === 'a' ? 'b' : 'c'
      return {
        id: 'terminal:tab:leaf',
        cut: orig,
        home: { variable: 'CODEX_HOME' as const, path: '/tmp/a' },
        movedTo: activeHost,
        handled: []
      }
    })
    let followupResult = false
    let now = NOW + 1_500
    let warm = async () => true
    let hydrated = true
    const tul = new TerminalUsageLimit({
      now: () => now,
      attemptTimeoutMs: 50,
      isSwitchingEnabled: () => true,
      readHookRow: () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal hook row fixture for TerminalUsageLimit
        hookRow as never,
      phaseOf: () => 'done',
      readCooldowns: () => ({ a: NOW + HOUR }),
      hostLaunchHome: async () => ({ variable: 'CODEX_HOME', path: '/tmp/a' }),
      paneMover: () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal mover stub for TerminalUsageLimit
        ({
          movePane: async () => {
            currentPane = { ...pane, pty: { ptyId: `pty-${activeHost}`, incarnationId: 'inc-2' } }
            return { moved: true, followupAccepted: Promise.resolve(followupResult) }
          },
          clearHolderSnapshots: () => {}
        }) as never,
      adapters: () =>
        new Map([
          [
            'codex',
            {
              ...unblockedAdapter,
              onwardAccount,
              switch: switchFn,
              terminal: {
                agents: ['codex'],
                resumes: true,
                warm: () => warm(),
                hostAccount: () => activeHost,
                limit: (r) =>
                  r.mainAgent?.failure?.error === 'usage_limit' ? { resetsAt: NOW + HOUR } : null,
                panes: async () => [],
                paneForKey: () =>
                  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal pane stub
                  currentPane as never,
                paneAccount: (p) => (hydrated ? (p.pty.ptyId === 'pty-a' ? 'a' : 'b') : undefined)
              }
            }
          ]
        ])
    })
    const doneChange = {
      kind: 'moved' as const,
      paneKey: 'tab:leaf',
      from: 'working' as const,
      to: 'done' as const,
      workspace: null
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal pane change stub
    tul.observe(doneChange as never)
    await tul.awaitLimitSwitch('tab:leaf', NOW)
    expect(switchFn).toHaveBeenCalledTimes(1)
    // Because followupAccepted resolved false, typed auth refusal must NOT trigger a second switch.
    hookRow = { ...row, stateStartedAt: NOW + 500 }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal pane change stub
    tul.observe(doneChange as never)
    await Promise.resolve()
    await Promise.resolve()
    expect(switchFn).toHaveBeenCalledTimes(1)
    // When followupAccepted resolves true, typed auth refusal triggers onward switch via adapter.onwardAccount.
    followupResult = true
    activeHost = 'a'
    currentPane = { ...pane, pty: { ptyId: 'pty-a', incarnationId: 'inc-3' } }
    hookRow = {
      ...row,
      stateStartedAt: NOW + 1_000,
      mainAgent: {
        state: 'done' as const,
        stateStartedAt: NOW + 1_000,
        outcome: 'failure' as const,
        failure: { error: 'usage_limit' }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal pane change stub
    tul.observe(doneChange as never)
    await tul.awaitLimitSwitch('tab:leaf', NOW + 1_000)
    expect(switchFn).toHaveBeenCalledTimes(2)
    hookRow = { ...row, stateStartedAt: NOW + 1_500 }
    const ready = Promise.withResolvers<boolean>()
    warm = vi.fn(() => {
      now += 50
      return ready.promise
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal pane change stub
    tul.observe(doneChange as never)
    // Worker turn-stop reports wait on this registered onward outcome.
    const onwardOutcome = tul.awaitLimitSwitch('tab:leaf', NOW + 1_500)
    expect(onwardOutcome).not.toBeNull()
    expect(await onwardOutcome).toEqual({ outcome: 'unmoved' })
    ready.resolve(true)
    await Promise.resolve()
    expect(await tul.awaitLimitSwitch('tab:leaf', NOW + 1_500)).toEqual({ outcome: 'unmoved' })
    expect(warm).toHaveBeenCalledTimes(2)
    hydrated = false
    warm = vi.fn(async () => false)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal pane change stub
    tul.observe(doneChange as never)
    expect(await tul.awaitLimitSwitch('tab:leaf', NOW + 1_500)).toEqual({ outcome: 'unmoved' })
    expect(warm).toHaveBeenCalledTimes(1)
    expect(switchFn).toHaveBeenCalledTimes(2)
    hydrated = true
    warm = async () => true
    tul.reconcileHydratedPane('tab:leaf')
    expect(await tul.awaitLimitSwitch('tab:leaf', NOW + 1_500)).toEqual({
      outcome: 'moved',
      continued: true
    })
    expect(switchFn).toHaveBeenCalledTimes(3)
    expect(currentPane.pty.ptyId).toBe('pty-c')
    expect(switchFn.mock.calls[2][0].cuts[0].onward).toEqual({
      accountId: 'b',
      signedOutAt: NOW + 500
    })
    expect(switchFn.mock.calls[2][0].cuts[0].record).toBeUndefined()
  })

  it('keeps 65-account walk history in one replaceable FIFO entry, bounds by roster, and avoids vault sign-out for non-auth causes', async () => {
    let settings: AutomaticAccountSwitchSettings = { automaticAccountSwitching: true }
    const cutId = 'chat-1:["turn-1",1000]'
    for (let i = 1; i <= 64; i++) {
      settings = {
        ...settings,
        ...nextAutomaticAccountSwitchState(
          settings,
          'antigravity',
          undefined,
          0,
          [formatHandledSwitchWalkEntry(cutId, [`acct-${i}`])],
          NOW + i
        )
      }
    }
    const rawEntries = settings.automaticAccountSwitchHandledCuts?.antigravity ?? []
    expect(rawEntries).toHaveLength(1)
    const handled = readAutomaticAccountSwitchHandledCuts(settings, 'antigravity')
    const root = readHandledSwitchRoot(handled, cutId)
    expect(root.present).toBe(true)
    expect(root.stopped).toBe(false)
    expect(root.visited.size).toBe(64)
    expect(root.visited.has('acct-1')).toBe(true)
    expect(root.visited.has('acct-64')).toBe(true)
    // Roster of 65 allows at most 64 moves (visited.size < 64 is false once 64 departed).
    expect(isOnwardSwitchCutEligible(handled, cutId, 'acct-65', 65, { maxHops: Infinity })).toBe(
      false
    )
    // Roster of 66 still allows acct-65 to hop to acct-66 (past the old 3-hop cap).
    expect(isOnwardSwitchCutEligible(handled, cutId, 'acct-65', 66, { maxHops: Infinity })).toBe(
      true
    )
    // Already-visited account cannot repeat.
    expect(isOnwardSwitchCutEligible(handled, cutId, 'acct-1', 66, { maxHops: Infinity })).toBe(
      false
    )
    // Missing evicted root cannot start again.
    expect(isOnwardSwitchCutEligible(new Set(), cutId, 'acct-2', 66, { maxHops: Infinity })).toBe(
      false
    )

    // Non-auth cause (prediction-denied / quota) stays blocked on same account even if updatedAt > failedAt.
    expect(
      isSignedOutContinueBlockedOnHost(
        settings,
        'antigravity',
        'acct-2',
        NOW + 10_000,
        NOW,
        'acct-2',
        cutId,
        'prediction-denied'
      )
    ).toBe(true)
    expect(
      isSignedOutContinueBlockedOnHost(
        settings,
        'antigravity',
        'acct-65',
        0,
        NOW,
        'acct-2',
        cutId,
        'prediction-denied'
      )
    ).toBe(false)

    expect(
      isSignedOutContinueBlockedOnHost(
        settings,
        'antigravity',
        'acct-3',
        0,
        NOW,
        'acct-2',
        cutId,
        'quota'
      )
    ).toBe(true)
    // prepareAgyOnwardCut never writes signedOutAt or signed-out label for prediction-denied or quota.
    const runPromptFreeUsageOp = vi.fn()
    const reasons: Parameters<typeof prepareAgyOnwardCut>[3] = []
    const prepared = await prepareAgyOnwardCut(
      {
        trigger: {
          id: 'chat-1',
          cut: { chain: 0, turnItemId: 'turn-1', turnEndedAt: NOW - 1_000 },
          home: { variable: 'ANTIGRAVITY_HOME', path: '/tmp/agy' },
          onward: { accountId: 'acct-65', signedOutAt: NOW, cause: 'prediction-denied' }
        },
        cutId,
        source: 'acct-65',
        handled,
        snapshot: {
          selected: { email: 'gcp@example.invalid', updatedAt: NOW + 10_000 },
          accountCount: 65
        },
        service: { runPromptFreeUsageOp },
        stillValid: () => true
      },
      {
        settings: () => ({ ...getDefaultSettings('/tmp'), ...settings }),
        saveState: (patch) => {
          settings = { ...settings, ...patch }
        },
        flushState: async () => {}
      },
      () => {},
      reasons
    )
    expect(prepared.skip).toBe(false)
    expect(runPromptFreeUsageOp).not.toHaveBeenCalled()
    if (!prepared.skip) {
      expect(prepared.label).toBeUndefined()
      expect(prepared.exhausted).toBe(true)
      await prepared.pushReason('no-other-account')
    }
    const afterStop = readHandledSwitchRoot(
      readAutomaticAccountSwitchHandledCuts(settings, 'antigravity'),
      cutId
    )
    expect(afterStop.stopped).toBe(true)
    expect(afterStop.visited.has('acct-65')).toBe(true)
    expect(settings.automaticAccountSwitchHandledCuts?.antigravity).toHaveLength(1)

    // Delimiter-safe round-trip even when account IDs contain `:walk:{` or `:out:`.
    const tricky = formatHandledSwitchWalkEntry(cutId, ['acct:walk:{1}', 'acct:out:2'], true)
    expect(parseHandledSwitchWalkEntry(tricky)).toEqual({
      cutId,
      out: ['acct:walk:{1}', 'acct:out:2'],
      stop: true
    })
    const mergedOut = mergeAutomaticAccountSwitchHandledCuts(
      new Set([formatHandledSwitchWalkEntry(cutId, ['acct-1'])]),
      [`${cutId}:out:acct:out:2`]
    )
    expect(mergedOut).toHaveLength(1)
    expect(parseHandledSwitchWalkEntry(mergedOut[0])).toEqual({
      cutId,
      out: ['acct-1', 'acct:out:2'],
      stop: false
    })

    expect(
      isSignedOutContinueBlockedOnHost(
        { ...settings, automaticAccountSwitching: true },
        'antigravity',
        ANTIGRAVITY_AUTH_ACCOUNT_IDS.geminiApiKey,
        0,
        NOW,
        'acct-2',
        cutId,
        'quota'
      )
    ).toBe(false)

    // Null selection stays blocked for non-auth causes; rollback aborts if handledCuts changed concurrently.
    expect(
      isSignedOutContinueBlockedOnHost(
        settings,
        'antigravity',
        null,
        0,
        NOW,
        'acct-2',
        cutId,
        'prediction-denied'
      )
    ).toBe(true)
    const beforeState: AutomaticAccountSwitchSettings = {
      accountCooldowns: { antigravity: {} },
      automaticAccountSwitchHandledCuts: { antigravity: ['root-a'] }
    }
    const recordedState = nextAutomaticAccountSwitchState(
      beforeState,
      'antigravity',
      undefined,
      0,
      [formatHandledSwitchWalkEntry('root-b', ['acct-1'])],
      NOW
    )
    const concurrentlyUpdated: AutomaticAccountSwitchSettings = {
      ...recordedState,
      automaticAccountSwitchHandledCuts: {
        antigravity: [formatHandledSwitchWalkEntry('root-b', ['acct-1', 'acct-2'], true)]
      }
    }
    expect(
      restoreAutomaticSwitchStatePatch(
        concurrentlyUpdated,
        beforeState,
        recordedState,
        'antigravity'
      )
    ).toBeNull()
  })
})

it('joins only fresh concurrent departures and refuses a previously visited target', () => {
  const settings = {
    ...getDefaultSettings('/tmp'),
    automaticAccountSwitching: true,
    automaticAccountSwitchFloors: { antigravity: 100 }
  }
  let target = 'B'
  const follow = followAgyHostMove(
    {
      settings: () => settings,
      isAgyHost: () => true,
      requireStore: () => ({
        getSettings: () => settings,
        updateSettings: (patch) => Object.assign(settings, patch)
      })
    },
    () => target
  )
  expect(follow('root', 'A', 99, false, true)).toBe(false)
  expect(follow('root', 'A', 101, true, true)).toBe(false)
  expect(follow('root', 'A', 101, false, true)).toBe(true)
  target = 'C'
  expect(follow('root', 'B', 102, false, true)).toBe(false)
  expect(follow('root', 'auth:oauth-business:B', 102, true, true)).toBe(false)
  expect(follow('root', 'B', 102, true, true)).toBe(true)
  target = 'A'
  expect(follow('root', 'C', 103, true, true)).toBe(false)
})
