import { CodexAccountSelection } from '../../codex-accounts/account-management/codex-account-selection'
import { ClaudeAccountSelection } from '../../claude-accounts/selection/claude-account-selection'
import { switchTargetHold } from '../../runtime/agent-session/installation/switch-target-hold'
import {
  makeCodexFixture,
  makeLimitFailure,
  makeWeeklyReading
} from './automatic-switch.test-fixture'
import { onwardAdapterMethods } from './automatic-switch-onward'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect } from 'vitest'
import type { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { installClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { ClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-router'
import { claudeStateFile } from '../../claude-accounts/sign-in/claude-account-folder'
import { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import {
  HOST_TEST_SESSION as SESSION,
  hostTestAttachParams
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendFailedTurn } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import { usageLimitAutoContinueSwitchDeps } from '../../runtime/agent-session/installation/usage-limit-account-usage'
import type { AutomaticSwitchAdapter } from './automatic-switch-adapter'
import { automaticAccountSwitchAfter } from '../../../shared/settings/host-owned-settings'
import { MANAGED_ACCOUNT_LANES, switchAccountAfterLimit } from './automatic-account-switch'
export const NOW = 1_800_000_000_000
export const HOUR = 60 * 60_000

/** Real selection, usage and sweep code over fixture accounts, with one attached chat. */
export async function createRenewalRig(
  provider: 'claude' | 'codex',
  ids: readonly string[],
  selectedId: string,
  accountCooldowns: Record<string, number>
) {
  const root = mkdtempSync(join(tmpdir(), 'orca-renewal-'))
  const { settings, accounts, transcriptPath } = makeCodexFixture(root, ids)
  let state: ReturnType<typeof getDefaultSettings> = {
    ...settings,
    nativeChatAutoContinueAfterUsageLimit: true,
    accountCooldowns: { [provider]: accountCooldowns },
    activeCodexManagedAccountId: selectedId,
    activeCodexManagedAccountIdsByRuntime: { host: selectedId, wsl: {} },
    activeClaudeManagedAccountId: selectedId,
    activeClaudeManagedAccountIdsByRuntime: { host: selectedId, wsl: {} },
    claudeManagedAccounts: ids.map((id) => ({
      id,
      email: `${id}@example.test`,
      organizationUuid: null,
      organizationName: null,
      authMethod: 'subscription-oauth',
      managedAuthPath: '',
      createdAt: NOW - HOUR,
      updatedAt: NOW - HOUR,
      lastAuthenticatedAt: NOW - HOUR
    })),
    providerAccountOrder: { [provider]: [...ids] }
  }
  const getSettings = () => state
  const updateSettings = (patch: Partial<typeof state>) => {
    state = { ...state, ...patch }
  }
  const store = { getSettings, updateSettings }
  const router = new ClaudeProfileRouter({
    getSettings,
    dataRoot: root,
    userHome: root,
    env: {}
  })
  if (provider === 'claude') {
    installClaudeProfileRouter(router)
    for (const id of ids) {
      const folder = router.accountHome(id)
      mkdirSync(folder, { recursive: true })
      writeFileSync(
        claudeStateFile(folder, root),
        JSON.stringify({ oauthAccount: { emailAddress: `${id}@example.test` } })
      )
      writeFileSync(
        join(folder, '.credentials.json'),
        JSON.stringify({ claudeAiOauth: { accessToken: 'fixture-only' } })
      )
    }
  }
  const lane = MANAGED_ACCOUNT_LANES[provider]
  const active = () => lane.hostId(state)!
  let attachingOn: string | undefined = 'a'
  const launchId = () => attachingOn ?? active()
  const selected = () =>
    provider === 'claude'
      ? { variable: 'CLAUDE_CONFIG_DIR' as const, path: router.accountHome(launchId()) }
      : {
          variable: 'CODEX_HOME' as const,
          path: accounts.find((a) => a.id === launchId())!.managedHomePath
        }
  const rateLimits = new RateLimitService()
  rateLimits.setProviderUsagePolicyResolver(() => 'enabled')
  rateLimits.setClaudeOAuthUsageEnabledResolver(() => true)
  const inactive = () => accounts.filter((a) => a.id !== active())
  rateLimits.setInactiveClaudeAccountsResolver(inactive)
  rateLimits.setInactiveCodexAccountsResolver(() =>
    inactive().map((a) => ({
      id: a.id,
      readingAccount: { accountId: a.id, runtime: 'host', wslDistro: null },
      resolveHome: () => ({ kind: 'ready', managedHomePath: a.managedHomePath })
    }))
  )
  const cache =
    provider === 'claude' ? rateLimits['inactiveClaudeCache'] : rateLimits['inactiveCodexCache']
  const reading = (id: string, usedPercent: number, resetsAt: number, updatedAt = NOW) =>
    makeWeeklyReading(provider, { id, usedPercent, resetsAt, updatedAt })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the host selection path runs with isolated fixture homes.
  const codexDeps = {
    store,
    rateLimits,
    configMirror: { safeSyncToManagedHomes: async () => {} },
    runtimeHome: { syncForCurrentSelection: () => {} },
    readIdentityFromHostHome: (_path: string, id: string) => ({
      providerAccountId: `provider-${id}`
    }),
    resolveSystemDefault: async () => null
  } as unknown as ConstructorParameters<typeof CodexAccountSelection>[0]
  const selection =
    provider === 'claude'
      ? new ClaudeAccountSelection(store, rateLimits, {
          router,
          syncForCurrentSelection: async () => {},
          publishAll: async () => {},
          removeAccountFolder: async () => {},
          prepareAccountFolder: async () => ({ configDir: root, readPath: root })
        })
      : new CodexAccountSelection(codexDeps)
  let clock = NOW + 1000
  const now = () => clock
  const targetHold = switchTargetHold(provider, getSettings, () => rateLimits, active)
  const deps = {
    lane,
    settings: getSettings,
    saveState: updateSettings,
    rateLimits,
    now,
    launchEnv: () => ({}),
    launchHome: async () => selected(),
    hostLaunchHome: async () => selected(),
    transcript: async () => transcriptPath,
    canPrepare: () => true
  }
  let seeded = false
  const moves: string[] = []
  const adapter: AutomaticSwitchAdapter = {
    provider,
    label: provider,
    idle: () => true,
    stateKey: () => active(),
    after: () => automaticAccountSwitchAfter(state, provider),
    targetHold,
    ...onwardAdapterMethods(provider, getSettings),
    switch: (request) =>
      switchAccountAfterLimit(
        { ...request, provider },
        {
          ...deps,
          select: async (id, commit) => {
            const result = await selection.select(id, undefined, () => commit(() => true))
            moves.push(active())
            return result
          }
        }
      )
  }
  const rig = await createQueuedMessageTestRig({
    agent: provider === 'claude' ? 'claude' : undefined,
    restartable: true,
    attach: { accountHome: selected() },
    acquiredAccountHome: selected,
    accountKey: launchId,
    now,
    usageLimitAutoContinue: {
      ...usageLimitAutoContinueSwitchDeps(getSettings, () => rateLimits, updateSettings),
      launchAccountId: active,
      accountUsage: async () => {
        const id = active()
        const read = () => {
          const live = rateLimits['state'][provider]
          return live?.usageMetadata?.readingAccount?.accountId === id ? live : null
        }
        return { scope: id, account: { key: id, read, refresh: () => false } }
      },
      accountWitness: active,
      isAccountSwitchingEnabled: () => seeded,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      automaticSwitchAdapters: new Map([[provider, adapter]])
    }
  })
  const { host, dispatch } = rig
  host.deps.launchAccountHome = async () => selected()
  const ready = async (id: string) => {
    await eventually(() =>
      expect(host.collaboratorsForTests().sessions.get(id)?.child?.phase).toBe('ready')
    )
    await host.setSessionTabVisibility(id, true)
  }
  await ready(SESSION)
  attachingOn = undefined
  const record = (id = SESSION) => rig.store.getRecord(id)!
  const sends = (id: string) =>
    dispatch.mock.calls.filter(([input]) => input.sessionId === id).length
  return {
    host,
    rateLimits,
    cache,
    reading,
    selected,
    active,
    deps,
    targetHold,
    moves,
    record,
    sends,
    now,
    settings: getSettings,
    updateSettings,
    replaceSettings: (next: typeof state) => void (state = next),
    enable: () => void (seeded = true),
    setClock: (at: number) => void (clock = at),
    thread: (id = SESSION) => record(id).providerHandleChain.at(-1)!.handle.nativeId,
    attachOn: async (sessionId: string, account: string) => {
      attachingOn = account
      const params = hostTestAttachParams(null, {
        accountHome: selected(),
        ...(provider === 'claude'
          ? {
              provider,
              agent: provider,
              providerHandle: { kind: provider, sessionId: crypto.randomUUID(), leafUuid: null }
            }
          : { providerHandle: { kind: 'codex' as const, threadId: crypto.randomUUID() } }),
        envelope: { ...hostTestAttachParams(null).envelope, sessionId }
      })
      expect(await host.attach(QUEUED_RIG_CALLER, params)).toMatchObject({ ok: true })
      await ready(sessionId)
      attachingOn = undefined
    },
    /** One full sweep, with the passes it asks for. */
    sweep: async () => {
      await host.usageLimitContinue.tick()
      await eventually(() => expect(host.usageLimitContinue['schedule']['running']).toBe(false))
    },
    isStopped: async (id: string) =>
      (await host.usageLimitContinue['deps'].readLoadedCut(id)) !== null,
    /** The provider took the chat's last continuation, so its turn can end. */
    acceptLast: async (sessionId: string) => {
      const sent = dispatch.mock.calls.findLast(([input]) => input.sessionId === sessionId)![0]
      await host.settleLateDispatch({
        sessionId,
        clientMessageId: sent.clientMessageId,
        providerIdentity: {
          provider: 'codex',
          threadId: record(sessionId).providerHandleChain.at(-1)!.handle.nativeId,
          turnId: `turn-${sent.clientMessageId}`,
          ordinal: 0
        }
      })
    },
    setOpenWork: (openWork: (id: string) => boolean) =>
      Object.assign(host.usageLimitContinue['holds'], {
        agentHasOpenWork: async (id: string) => openWork(id)
      }),
    readLive: (usedPercent: number, resetsAt: number) =>
      rateLimits['updateState']({
        ...rateLimits['state'],
        [provider]: reading(active(), usedPercent, resetsAt, clock)
      }),
    stop: async (
      id: string,
      resetsAt: number,
      at: number,
      weekly = false,
      name = 'usage-limited'
    ) => {
      const { journal } = await host.conversation(id)
      const fence = record(id).lease.runtimeFence
      await appendFailedTurn(
        journal,
        { fence, at, name },
        makeLimitFailure(provider, resetsAt, weekly)
      )
    },
    dispose: async () => {
      await rig.dispose()
      rmSync(root, { recursive: true, force: true })
    }
  }
}
