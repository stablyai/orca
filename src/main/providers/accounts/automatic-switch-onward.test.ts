import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { AutomaticAccountSwitchSettings } from '../../../shared/settings/host-owned-settings'
import { AGY_HOST_SELECTION } from '../../antigravity/agy-account-selection'
import { ANTIGRAVITY_AUTH_ACCOUNT_IDS } from '../../antigravity/agy-usage-limit-accounts'
import { UsageLimitAccountHolds } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-account-hold'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import type { AutomaticSwitchAdapter, AutomaticSwitchProvider } from './automatic-switch-adapter'
import { isSignedOutContinueBlockedOnHost, onwardAdapterMethods } from './automatic-switch-onward'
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
})
