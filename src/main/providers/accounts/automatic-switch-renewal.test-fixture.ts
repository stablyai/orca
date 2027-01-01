import { managedSwitchHistory } from './account-refusals'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, vi } from 'vitest'
import {
  agentJournalSubmissionKey,
  agentJournalItemKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { installClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { ClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-router'
import { ClaudeAccountSelection } from '../../claude-accounts/selection/claude-account-selection'
import { claudeStateFile } from '../../claude-accounts/sign-in/claude-account-folder'
import { CodexAccountSelection } from '../../codex-accounts/account-management/codex-account-selection'
import {
  HOST_TEST_SESSION as SESSION,
  hostTestAttachParams
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { appendFailedTurn } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import { switchTargetHold } from '../../runtime/agent-session/installation/switch-target-hold'
import { usageLimitAutoContinueSwitchDeps } from '../../runtime/agent-session/installation/usage-limit-account-usage'
import { MANAGED_ACCOUNT_LANES, switchAccountAfterLimit } from './automatic-account-switch'
import type { AutomaticSwitchAdapter } from './automatic-switch-adapter'
import { onwardAdapterMethods } from './automatic-switch-onward'
import { makeCodexAccounts, makeLimitFailure, makeReading } from './automatic-switch.test-fixture'

export const NOW = 1_800_000_000_000
export const HOUR = 60 * 60_000

/** Real selection, usage and sweep code over fixture accounts, with one chat attached on A. */
export async function createRenewalRig(
  provider: 'claude' | 'codex',
  ids: readonly string[],
  selectedId: string,
  accountCooldowns: Record<string, number>
) {
  const root = mkdtempSync(join(tmpdir(), 'orca-renewal-'))
  const accounts = makeCodexAccounts(root, ids).map((account) => ({
    ...account,
    lastAuthenticatedAt: NOW - HOUR
  }))
  const transcriptPath = join(root, '2026', '12', '24', 'rollout-1.jsonl')
  mkdirSync(dirname(transcriptPath), { recursive: true })
  writeFileSync(transcriptPath, '{}\n')
  let state: ReturnType<typeof getDefaultSettings> = {
    ...getDefaultSettings(root),
    automaticAccountSwitching: true,
    nativeChatAutoContinueAfterUsageLimit: true,
    accountCooldowns: { [provider]: accountCooldowns },
    providerAccountOrder: { [provider]: [...ids] },
    codexManagedAccounts: accounts,
    activeCodexManagedAccountId: selectedId,
    activeCodexManagedAccountIdsByRuntime: { host: selectedId, wsl: {} },
    claudeManagedAccounts: accounts.map(({ id, email, createdAt, updatedAt }) => ({
      id,
      email,
      organizationUuid: null,
      organizationName: null,
      authMethod: 'subscription-oauth',
      managedAuthPath: '',
      createdAt,
      updatedAt,
      lastAuthenticatedAt: NOW - HOUR
    })),
    activeClaudeManagedAccountId: selectedId,
    activeClaudeManagedAccountIdsByRuntime: { host: selectedId, wsl: {} }
  }
  const getSettings = () => state
  const updateSettings = (patch: Partial<typeof state>) => {
    state = { ...state, ...patch }
  }
  const store = { getSettings, updateSettings, updateSettingsAndFlush: vi.fn() }
  const router = new ClaudeProfileRouter({ getSettings, dataRoot: root, userHome: root, env: {} })
  if (provider === 'claude') {
    installClaudeProfileRouter(router)
    for (const { id, email } of accounts) {
      const folder = router.accountHome(id)
      mkdirSync(folder, { recursive: true })
      const login = { oauthAccount: { emailAddress: email } }
      writeFileSync(claudeStateFile(folder, root), JSON.stringify(login))
      const credentials = { claudeAiOauth: { accessToken: 'fixture-only' } }
      writeFileSync(join(folder, '.credentials.json'), JSON.stringify(credentials))
    }
  }

  const lane = MANAGED_ACCOUNT_LANES[provider]
  const active = () => lane.hostId(state)!
  let attachingOn: string | undefined = 'a'
  const launchId = () => attachingOn ?? active()
  const codexHome = () => accounts.find((a) => a.id === launchId())!.managedHomePath
  const launchHome = () =>
    provider === 'claude'
      ? { variable: 'CLAUDE_CONFIG_DIR' as const, path: router.accountHome(launchId()) }
      : { variable: 'CODEX_HOME' as const, path: codexHome() }

  const rateLimits = new RateLimitService()
  rateLimits.setProviderUsagePolicyResolver(() => 'enabled')
  rateLimits.setClaudeOAuthUsageEnabledResolver(() => true)
  const inactive = () => accounts.filter((a) => a.id !== active())
  rateLimits.setInactiveClaudeAccountsResolver(inactive)
  rateLimits.setInactiveCodexAccountsResolver(() =>
    inactive().map(({ id, managedHomePath }) => ({
      id,
      readingAccount: { accountId: id, runtime: 'host', wslDistro: null },
      resolveHome: () => ({ kind: 'ready', managedHomePath })
    }))
  )
  const { readings, inactiveClaude, inactiveCodex } = rateLimits['parts']
  const cache = provider === 'claude' ? inactiveClaude.cache : inactiveCodex.cache

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the host selection path runs with isolated fixture homes.
  const codexDeps = {
    store,
    rateLimits,
    configMirror: { safeSyncToManagedHomes: async () => {} },
    runtimeHome: { syncForCurrentSelection: () => {} },
    readIdentityFromHostHome: (_path: string, id: string) => ({ providerAccountId: id }),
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
  let enabled = false
  let refusing = false
  const lookup = vi.fn(async () => launchHome())
  const now = () => clock
  const moves: string[] = []
  const select = async (id: string, commit: (stillIdle: () => boolean) => void) => {
    if (refusing) {
      commit(() => true)
      moves.push('refused')
      return undefined
    }
    const result = await selection.select(id, undefined, () => commit(() => true))
    moves.push(active())
    return result
  }
  const targetHold = switchTargetHold(provider, getSettings, () => rateLimits, active)
  const adapter: AutomaticSwitchAdapter = {
    provider,
    label: provider,
    idle: () => true,
    stateKey: active,
    ...managedSwitchHistory(provider, getSettings, () => rateLimits),
    targetHold,
    ...onwardAdapterMethods(provider, getSettings),
    ...(provider === 'claude' && {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a chosen account's target reads only the selected account.
      terminal: { hostAccount: active } as unknown as AutomaticSwitchAdapter['terminal']
    }),
    switch: (request) =>
      switchAccountAfterLimit(
        { ...request, provider },
        {
          lane,
          settings: getSettings,
          saveState: updateSettings,
          rateLimits,
          now,
          launchEnv: () => ({}),
          launchHome: lookup,
          hostLaunchHome: async () => launchHome(),
          transcript: async () => transcriptPath,
          canPrepare: () => true,
          select
        }
      )
  }
  const rig = await createQueuedMessageTestRig({
    agent: provider === 'claude' ? 'claude' : undefined,
    restartable: true,
    attach: { accountHome: launchHome() },
    // A Claude start for a chosen account must prove the folder it ran in.
    wrapAdapter: (adapter) => ({
      ...adapter,
      acquire: async (request) => {
        const acquired = await adapter.acquire(request)
        const accountId = request.targetAccount?.accountId
        if (provider !== 'claude' || !accountId) {
          return acquired
        }
        const home = router.accountHome(accountId)
        const recipe = { route: 'managed' as const, accountId, home }
        return {
          ...acquired,
          launchAccount: {
            kind: 'fresh' as const,
            ...recipe,
            accountHome: { variable: 'CLAUDE_CONFIG_DIR' as const, path: home },
            accountAcquisition: { recipe, generation: acquired.acquisitionGeneration }
          }
        }
      }
    }),
    acquiredAccountHome: launchHome,
    accountKey: launchId,
    now,
    usageLimitAutoContinue: {
      ...usageLimitAutoContinueSwitchDeps(getSettings, () => rateLimits, updateSettings),
      launchAccountId: active,
      accountUsage: async () => {
        const id = active()
        const read = () => {
          const live = readings.current[provider]
          return live?.usageMetadata?.readingAccount?.accountId === id ? live : null
        }
        return { scope: id, account: { key: id, read, refresh: () => false } }
      },
      accountWitness: active,
      isAccountSwitchingEnabled: () => enabled,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      automaticSwitchAdapters: new Map([[provider, adapter]])
    }
  })
  const { host, dispatch } = rig
  host.deps.launchAccountHome = async () => launchHome()
  const ready = async (id: string) => {
    await eventually(() =>
      expect(host.collaboratorsForTests().sessions.get(id)?.child?.phase).toBe('ready')
    )
    await host.tabs.setSessionTabVisibility(id, true)
    attachingOn = undefined
  }
  await ready(SESSION)
  const record = (id = SESSION) => rig.store.getRecord(id)!
  const thread = (id = SESSION) => record(id).providerHandleChain.at(-1)!.handle.nativeId
  const sent = (id: string) => dispatch.mock.calls.filter(([input]) => input.sessionId === id)
  return {
    host,
    adapter,
    rateLimits,
    targetHold,
    lookup,
    moves,
    select,
    transcriptPath,
    active,
    launchHome,
    now,
    record,
    thread,
    sends: (id = SESSION) => sent(id).length,
    settings: getSettings,
    updateSettings,
    marks: () => state.accountCooldowns?.[provider],
    enable: () => void (enabled = true),
    refuse: (refuse = true) => void (refusing = refuse),
    setClock: (at: number) => void (clock = at),
    readWindows: (id: string, session?: number, weekly?: number) =>
      cache.set(
        id,
        makeReading(provider, id, {
          session: session === undefined ? undefined : [session, NOW + 3 * HOUR],
          weekly: weekly === undefined ? undefined : [weekly, NOW + 60 * HOUR],
          updatedAt: clock
        })
      ),
    /** A usage reading of another account. */
    readInactive: (id: string, usedPercent: number, resetsAt: number, updatedAt = clock) =>
      void cache.set(id, makeReading(provider, id, { weekly: [usedPercent, resetsAt], updatedAt })),
    /** A usage reading of the selected account. */
    readLive: (usedPercent: number, resetsAt: number) =>
      readings.set(
        provider,
        makeReading(provider, active(), { weekly: [usedPercent, resetsAt], updatedAt: clock })
      ),
    attachOn: async (sessionId: string, account: string) => {
      attachingOn = account
      const params = hostTestAttachParams(null, {
        accountHome: launchHome(),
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
    },
    async onwardWait(last: string) {
      const limit = host.usageLimitContinue
      const turn = agentJournalItemKey({ provider: 'orca', clientMessageId: 'second' })
      const root = agentJournalItemKey({ provider: 'orca', clientMessageId: 'usage-limited' })
      const line = limit.noticeAt(SESSION, turn)
      await this.sweep()
      await eventually(() => expect(moves).toEqual(['b', last]))
      await this.sweep()
      if (last === 'c') {
        clock = NOW + 70000
        await this.sweep()
      }
      return [
        await limit.pendingReplyTurn(SESSION, turn),
        await limit.pendingReplyTurn(SESSION, root),
        await line
      ]
    },
    /** One full sweep, with the passes it asks for. */
    sweep: async () => {
      await host.usageLimitContinue.tick()
      await eventually(() => expect(host.usageLimitContinue['schedule']['running']).toBe(false))
    },
    /** The provider took the chat's last continuation, so its turn can end. */
    acceptLast: async (sessionId: string) => {
      const { clientMessageId } = sent(sessionId).at(-1)![0]
      const [threadId, turnId] = [thread(sessionId), `turn-${clientMessageId}`]
      const providerIdentity = { provider: 'codex' as const, threadId, turnId, ordinal: 0 }
      await host.mutations.settleLateDispatch({ sessionId, clientMessageId, providerIdentity })
    },
    setOpenWork: (openWork: (id: string) => boolean) =>
      Object.assign(host.usageLimitContinue['holds'], {
        agentHasOpenWork: async (id: string) => openWork(id)
      }),
    stop: async (
      id: string,
      resetsAt: number | 'signed-out' | 'no-plan' | undefined,
      at: number,
      weekly = false,
      name = 'usage-limited',
      continued = false
    ) => {
      const { journal } = await host.conversation(id)
      const userItemId = continued
        ? agentJournalSubmissionKey(sent(id).at(-1)![0].clientMessageId)
        : undefined
      const turn = { fence: record(id).lease.runtimeFence, at, name, userItemId }
      const failure =
        resetsAt === 'signed-out'
          ? agentSessionFailureFact('notSignedIn')
          : resetsAt === 'no-plan'
            ? agentSessionFailureFact('providerResponseFailed', { noSubscription: true })
            : makeLimitFailure(provider, resetsAt, weekly)
      await appendFailedTurn(journal, turn, failure)
    },
    dispose: async () => {
      await rig.dispose()
      rmSync(root, { recursive: true, force: true })
    }
  }
}

export async function acceptOnB(t: Awaited<ReturnType<typeof createRenewalRig>>) {
  t.enable()
  await t.sweep()
  await eventually(() => expect(t.sends()).toBe(1))
  await t.acceptLast(SESSION)
  t.setClock(NOW + 5000)
}
