import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { AutomaticAccountSwitchSettings } from '../../../shared/settings/host-owned-settings'
import { AGY_HOST_SELECTION } from '../../antigravity/agy-account-selection'
import { ANTIGRAVITY_AUTH_ACCOUNT_IDS } from '../../antigravity/agy-usage-limit-accounts'
import { UsageLimitAccountHolds } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-account-hold'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import type { AutomaticSwitchAdapter, AutomaticSwitchProvider } from './automatic-switch-adapter'
import {
  isOnwardSwitchCutEligible,
  isSignedOutContinueAllowed,
  isSignedOutContinueBlockedOnHost,
  onwardAdapterMethods,
  signedOutCutFence
} from './automatic-switch-onward'
import { buildOnwardSwitchCut, onwardSwitchMeta } from './automatic-switch-onward-cuts'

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
})

describe('automatic-switch-onward invariants', () => {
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

  it('tracks hop counts for modelUnavailable refusals so hopped-to accounts continue without double-hopping', () => {
    const hop1Settings: AutomaticAccountSwitchSettings = {
      automaticAccountSwitching: true,
      automaticAccountSwitchFloors: { antigravity: NOW - 10_000 },
      automaticAccountSwitchHandledCuts: { antigravity: ['c', 'c:out:acct-b'] }
    }
    // After hopping B -> C (1 out marker) for a 1-hop failure, C is unblocked and does not hop again prematurely.
    expect(
      isOnwardSwitchCutEligible(
        new Set(hop1Settings.automaticAccountSwitchHandledCuts!.antigravity),
        'c',
        'acct-c',
        3,
        1
      )
    ).toBe(false)
    expect(
      isSignedOutContinueBlockedOnHost(
        hop1Settings,
        'antigravity',
        'acct-c',
        0,
        NOW,
        undefined,
        'c',
        'modelUnavailable',
        1
      )
    ).toBe(false)

    // Once C also fails (failedHops = 2), C is blocked from retrying and eligible to hop onward.
    expect(
      isOnwardSwitchCutEligible(
        new Set(hop1Settings.automaticAccountSwitchHandledCuts!.antigravity),
        'c',
        'acct-c',
        3,
        2
      )
    ).toBe(true)
    expect(
      isSignedOutContinueBlockedOnHost(
        hop1Settings,
        'antigravity',
        'acct-c',
        0,
        NOW,
        undefined,
        'c',
        'modelUnavailable',
        2
      )
    ).toBe(true)

    // Re-signing in to the same refusing account does not unblock a modelUnavailable refusal.
    expect(
      isSignedOutContinueBlockedOnHost(
        hop1Settings,
        'antigravity',
        'acct-b',
        NOW + 10_000,
        NOW,
        'acct-b',
        'c',
        'modelUnavailable',
        1
      )
    ).toBe(true)

    // A start-time refusal at the original cut's fence does not blame the original limited account A.
    const recordOnA = agentSessionRecordFixture({
      sessionId: 'chat-1',
      provider: 'antigravity',
      launchedAccount: {
        fence: 1,
        accountHome: { variable: 'GEMINI_HOME', path: '/a' },
        accountId: 'acct-a'
      }
    })
    let observedFailedId: string | undefined = 'sentinel'
    const allowed = isSignedOutContinueAllowed(
      {
        store: { getRecord: () => recordOnA },
        usageLimitAutoContinue: {
          automaticSwitchAdapters: new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([
            [
              'antigravity',
              {
                ...unblockedAdapter,
                provider: 'antigravity',
                label: 'Antigravity',
                isSignedOutContinueBlocked: (_r, _at, failedId) => {
                  observedFailedId = failedId
                  return true
                }
              }
            ]
          ])
        }
      },
      'chat-1',
      {
        turnItemId: 'turn-1',
        resetsAt: NOW + HOUR,
        chain: 0,
        fence: 1,
        modelUnavailable: { at: NOW, fence: 1, hops: 1 }
      }
    )
    expect(allowed).toBe(false)
    expect(observedFailedId).toBeUndefined()

    // Keep fence 3 (B's failing launch) rather than falling back to fence 1 (A) when open() fails after acquire.
    expect(
      signedOutCutFence(3, {
        fence: 1,
        modelUnavailable: { fence: 4 }
      })
    ).toBe(3)
    expect(
      signedOutCutFence(1, {
        fence: 1,
        modelUnavailable: { fence: 4 }
      })
    ).toBe(1)

    // 5-account pool: 3 out markers (b, c, d) still allows hop 4 (e -> a), capped at accountCount - 1 = 4.
    const fourBackupHandled = new Set(['c', 'c:out:acct-b', 'c:out:acct-c', 'c:out:acct-d'])
    expect(isOnwardSwitchCutEligible(fourBackupHandled, 'c', 'acct-e', 5, 4)).toBe(true)
    const fiveOutHandled = new Set([...fourBackupHandled, 'c:out:acct-e'])
    expect(isOnwardSwitchCutEligible(fiveOutHandled, 'c', 'acct-a', 5, 5)).toBe(false)

    // Fallback B open() failure resolves failedId='acct-b' so toggling keeps B blocked and switching to C unblocks C.
    const recordOnB = agentSessionRecordFixture({
      sessionId: 'chat-2',
      provider: 'antigravity',
      launchedAccount: {
        fence: 2,
        accountHome: { variable: 'GEMINI_HOME', path: '/b' },
        accountId: 'acct-b'
      }
    })
    const openFailCut = {
      turnItemId: 'turn-1',
      resetsAt: NOW + HOUR,
      chain: 0,
      fence: 1,
      turnEndedAt: NOW - 1_000,
      modelUnavailable: { at: NOW, fence: 3, hops: 1 }
    }
    const cutId = `chat-2:${JSON.stringify(['turn-1', NOW + HOUR])}`
    let activeTarget = 'acct-b'
    let switchSettings: AutomaticAccountSwitchSettings = {
      automaticAccountSwitchFloors: { antigravity: NOW + 5_000 },
      automaticAccountSwitchHandledCuts: { antigravity: [cutId] }
    }
    vi.spyOn(AGY_HOST_SELECTION, 'target').mockImplementation(() => activeTarget)
    const agyMethods = onwardAdapterMethods(
      'antigravity',
      () => ({ ...getDefaultSettings('/tmp'), ...switchSettings }),
      () => activeTarget
    )
    const agyAdapter: AutomaticSwitchAdapter = {
      ...unblockedAdapter,
      provider: 'antigravity',
      label: 'Antigravity',
      ...agyMethods
    }
    const agyHost = {
      store: { getRecord: () => recordOnB },
      usageLimitAutoContinue: {
        automaticSwitchAdapters: new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([
          ['antigravity', agyAdapter]
        ])
      }
    }
    // Staying on B after toggle off->on (floor > signedOutAt) stays blocked.
    expect(isSignedOutContinueAllowed(agyHost, 'chat-2', openFailCut)).toBe(false)
    // Concurrent switch to healthy C unblocks C and does NOT build an onward cut blaming C.
    activeTarget = 'acct-c'
    expect(isSignedOutContinueAllowed(agyHost, 'chat-2', openFailCut)).toBe(true)
    expect(
      buildOnwardSwitchCut('chat-2', recordOnB, openFailCut, cutId, agyAdapter)
    ).toBeUndefined()

    // Once B is in :out:, a hop-2 failure on C before proveOwner clears stale failedId='acct-b' so C stays eligible.
    switchSettings = {
      automaticAccountSwitchFloors: { antigravity: NOW - 10_000 },
      automaticAccountSwitchHandledCuts: { antigravity: [cutId, `${cutId}:out:acct-b`] }
    }
    const hop2PreProveCut = {
      ...openFailCut,
      modelUnavailable: { at: NOW + 1_000, fence: 4, hops: 2 }
    }
    expect(isSignedOutContinueAllowed(agyHost, 'chat-2', hop2PreProveCut)).toBe(false)
    expect(
      buildOnwardSwitchCut('chat-2', recordOnB, hop2PreProveCut, cutId, agyAdapter)
    ).toMatchObject({
      onward: { accountId: 'acct-c', reason: 'modelUnavailable', hops: 2 }
    })

    // Mixed cuts on all-cooling-down write :stop only for notSignedIn and preserve per-cut reason and hop.
    const savedPatches: AutomaticAccountSwitchSettings['automaticAccountSwitchHandledCuts'][] = []
    const baseHandled = new Set(['cut-m', 'cut-s', 'cut-s:out:acct-x'])
    const mixedMeta = onwardSwitchMeta(
      true,
      baseHandled,
      [
        {
          id: 'cut-m',
          cut: { turnItemId: 't1', chain: 0, turnEndedAt: NOW },
          home: { variable: 'CODEX_HOME', path: '/b' },
          onward: { accountId: 'acct-b', signedOutAt: NOW, reason: 'modelUnavailable', hops: 1 }
        },
        {
          id: 'cut-s',
          cut: { turnItemId: 't2', chain: 0, turnEndedAt: NOW },
          home: { variable: 'CODEX_HOME', path: '/b' },
          onward: { accountId: 'acct-b', signedOutAt: NOW, reason: 'notSignedIn', hops: 2 }
        }
      ],
      (c) => c.id,
      'b@example.invalid',
      {
        provider: 'codex',
        settings: () => ({
          ...getDefaultSettings('/tmp'),
          automaticAccountSwitchHandledCuts: { codex: [...baseHandled] }
        }),
        saveState: (patch) => savedPatches.push(patch.automaticAccountSwitchHandledCuts)
      }
    )
    const mixedResult = mixedMeta.reasonResult('all-cooling-down')
    expect(savedPatches).toEqual([{ codex: ['cut-m', 'cut-s', 'cut-s:out:acct-x', 'cut-s:stop'] }])
    expect(mixedResult.reasons).toMatchObject([
      { reason: 'all-cooling-down', onwardReason: 'modelUnavailable', hop: 1 },
      { reason: 'all-cooling-down', onwardReason: 'notSignedIn', hop: 2 }
    ])
  })
})
