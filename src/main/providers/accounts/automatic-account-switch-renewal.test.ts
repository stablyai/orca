import { CodexAccountSelection } from '../../codex-accounts/account-management/codex-account-selection'
import { ClaudeAccountSelection } from '../../claude-accounts/selection/claude-account-selection'
import { switchTargetHold } from '../../runtime/agent-session/installation/switch-target-hold'
import { makeCodexFixture } from './automatic-switch.test-fixture'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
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
import { appendUsageLimitedTurn } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import { usageLimitAutoContinueSwitchDeps } from '../../runtime/agent-session/installation/usage-limit-account-usage'
import type { AutomaticSwitchAdapter } from './automatic-switch-adapter'
import { automaticAccountSwitchAfter } from '../../../shared/settings/host-owned-settings'
import { MANAGED_ACCOUNT_LANES, switchAccountAfterLimit } from './automatic-account-switch'
const NOW = 1_800_000_000_000
const HOUR = 60 * 60_000

afterEach(() => installClaudeProfileRouter(undefined))

it.each([
  ['codex', 'x.w.10080', 0, 0],
  ['codex', 'all', 0, 0],
  ['claude', 'c.7d', 0, 0],
  ['codex', 'all', 1, 0],
  ['codex', 'all', 1, 1000],
  ['codex', 'all', 64, 0]
] as const)(
  'continues once after selection evicts the %s %s renewal reading (%s stops on A beside one on B, dated %s ms earlier)',
  async (provider, bucket, stops, offset) => {
    const root = mkdtempSync(join(tmpdir(), 'orca-renewal-'))
    try {
      const ids = stops ? ['a', 'b', 'c'] : ['a', 'b']
      const { settings, accounts, transcriptPath } = makeCodexFixture(root, ids)
      const key = `v1:m:b:${bucket}`
      const until = NOW + 24 * HOUR
      let state: ReturnType<typeof getDefaultSettings> = {
        ...settings,
        nativeChatAutoContinueAfterUsageLimit: true,
        accountCooldowns: { [provider]: { [key]: until, other: until } },
        activeClaudeManagedAccountId: 'a',
        activeClaudeManagedAccountIdsByRuntime: { host: 'a', wsl: {} },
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
        providerAccountOrder: { [provider]: ids }
      }
      const getSettings = () => state
      let movedToB: typeof state | undefined
      let blockedAgain = false
      const updateSettings = (patch: Partial<typeof state>) => {
        state = { ...state, ...patch }
        blockedAgain ||= movedToB !== undefined && !!state.accountCooldowns?.[provider]?.[key]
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
      let attachingOn: string | undefined
      const launchId = () => attachingOn ?? active()
      const selected = () =>
        provider === 'claude'
          ? { variable: 'CLAUDE_CONFIG_DIR' as const, path: router.accountHome(active()) }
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
      cache.set('b', {
        provider,
        status: 'ok',
        error: null,
        session: null,
        weekly: {
          usedPercent: 8,
          windowMinutes: 10080,
          resetsAt: until + HOUR,
          resetDescription: null
        },
        updatedAt: NOW,
        usageMetadata: { readingAccount: { accountId: 'b', runtime: 'host', wslDistro: null } }
      })
      if (stops) {
        cache.set('c', {
          ...cache.get('b')!,
          usageMetadata: { readingAccount: { accountId: 'c', runtime: 'host', wslDistro: null } }
        })
      }
      const selection =
        provider === 'claude'
          ? new ClaudeAccountSelection(store, rateLimits, {
              router,
              syncForCurrentSelection: async () => {},
              publishAll: async () => {},
              removeAccountFolder: async () => {},
              prepareAccountFolder: async () => ({ configDir: root, readPath: root })
            })
          : new CodexAccountSelection({
              store,
              rateLimits,
              configMirror: { safeSyncToManagedHomes: async () => {} },
              runtimeHome: { syncForCurrentSelection: () => {} },
              readIdentityFromHostHome: (_path: string, id: string) => ({
                providerAccountId: `provider-${id}`
              }),
              resolveSystemDefault: async () => null
              // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the host selection path runs with isolated fixture homes.
            } as unknown as ConstructorParameters<typeof CodexAccountSelection>[0])
      const now = () => NOW + 1000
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
      let refused = false
      const attempt = (turnEndedAt: number) => {
        return switchAccountAfterLimit(
          {
            provider,
            isCurrent: () => true,
            commitAtCut: async (_cut, run) => run(),
            cuts: [
              {
                id: 'stopped',
                launchedAccountId: active(),
                home: selected(),
                sourceProof: { kind: 'managed', accountId: active() },
                cut: {
                  chain: 0,
                  fence: 1,
                  turnItemId: String(turnEndedAt),
                  turnEndedAt,
                  resetsAt: until,
                  blockers:
                    bucket === 'all'
                      ? undefined
                      : [
                          provider === 'claude'
                            ? { provider, scope: '7d', resetsAt: until }
                            : { provider, scope: 'window', minutes: 10080, resetsAt: until }
                        ]
                }
              }
            ]
          },
          {
            ...deps,
            select: async (_id, commit) => {
              commit(() => true)
              refused = true
              return undefined
            }
          }
        )
      }
      const initial = state
      await attempt(NOW - 100)
      expect(refused).toBe(true)
      expect(state.accountCooldowns?.[provider]?.[key]).toBe(until)
      expect(state.automaticAccountSwitchHandledCuts?.[provider]).toBeUndefined()
      state = initial
      let seeded = false
      const adapter: AutomaticSwitchAdapter = {
        provider,
        label: provider,
        idle: () => true,
        stateKey: () => active(),
        after: () => automaticAccountSwitchAfter(state, provider),
        targetHold,
        switch: (request) =>
          switchAccountAfterLimit(
            { ...request, provider },
            {
              ...deps,
              select: async (id, commit) => {
                const result = await selection.select(id, undefined, () => commit(() => true))
                movedToB ??= state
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
          accountWitness: active,
          isAccountSwitchingEnabled: () => seeded,
          isWorkspaceAsleep: () => false,
          subscribe: () => () => {},
          automaticSwitchAdapters: new Map([[provider, adapter]])
        }
      })
      try {
        const { host, dispatch } = rig
        host.deps.launchAccountHome = async () => selected()
        await eventually(() =>
          expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
        )
        await host.setSessionTabVisibility(SESSION, true)
        const record = () => rig.store.getRecord(SESSION)!
        const thread = () => record().providerHandleChain.at(-1)!.handle.nativeId
        const original = thread()
        if (stops) {
          const attachStopped = async (sessionId: string, resetsAt: number) => {
            const params = hostTestAttachParams(null, {
              accountHome: selected(),
              providerHandle: { kind: 'codex', threadId: crypto.randomUUID() },
              envelope: { ...hostTestAttachParams(null).envelope, sessionId }
            })
            expect(await host.attach(QUEUED_RIG_CALLER, params)).toMatchObject({ ok: true })
            await eventually(() =>
              expect(host.collaboratorsForTests().sessions.get(sessionId)?.child?.phase).toBe(
                'ready'
              )
            )
            await host.setSessionTabVisibility(sessionId, true)
            const { journal } = await host.conversation(sessionId)
            await appendUsageLimitedTurn(journal, {
              fence: rig.store.getRecord(sessionId)!.lease.runtimeFence,
              resetsAt,
              at: NOW - 10
            })
          }
          for (let i = 1; i < stops; i++) {
            await attachStopped(`session-a-${i}`, NOW + HOUR)
          }
          attachingOn = 'b'
          await attachStopped('session-b', until - offset)
          attachingOn = undefined
        }
        const { journal } = await host.conversation(SESSION)
        await appendUsageLimitedTurn(journal, {
          fence: record().lease.runtimeFence,
          resetsAt: NOW + HOUR,
          at: NOW + 10
        })
        seeded = true
        await host.usageLimitContinue.tick()
        if (stops) {
          const sends = (id: string) =>
            dispatch.mock.calls.filter(([input]) => input.sessionId === id).length
          await eventually(() => {
            expect(sends(SESSION)).toBe(1)
            expect(sends('session-b')).toBe(1)
          })
          await host.usageLimitContinue.tick()
          expect(sends(SESSION)).toBe(1)
          expect(sends('session-b')).toBe(1)
          expect(thread()).toBe(original)
          expect(movedToB?.activeCodexManagedAccountId).toBe('b')
          expect(blockedAgain).toBe(false)
          expect(cache.has('b')).toBe(false)
          // An earlier stop on B still looks for another account, even though B has room.
          expect(active()).toBe('c')
          return
        }
        expect(active()).toBe('b')
        expect(rateLimits.cachedAccountUsage(provider, true).size).toBe(0)
        expect(targetHold('b', undefined, now())).toBeUndefined()
        await eventually(() => expect(dispatch).toHaveBeenCalledTimes(1))
        await host.usageLimitContinue.tick()
        expect(dispatch).toHaveBeenCalledTimes(1)
        expect(thread()).toBe(original)
        expect(record().launchedAccount?.accountHome).toEqual(selected())
        expect(state.accountCooldowns?.[provider]).toEqual({
          'v1:m:a:all': NOW + HOUR,
          other: until
        })
        rateLimits['updateState']({
          ...rateLimits['state'],
          [provider]: {
            provider,
            status: 'error',
            error: 'unavailable',
            updatedAt: now(),
            session: null,
            weekly: null,
            usageMetadata: { readingAccount: { accountId: 'b', runtime: 'host', wslDistro: null } }
          }
        })
        expect(targetHold('b', undefined, now())).toBeUndefined()
        state = structuredClone(state)
        expect(
          switchTargetHold(provider, getSettings, () => null)('b', undefined, now())
        ).toBeUndefined()
        refused = false
        await attempt(NOW - 100)
        expect(refused).toBe(false)
        expect(state.accountCooldowns?.[provider]?.[key]).toBeUndefined()
        await attempt(now())
        expect(targetHold('b', undefined, now())).toBe(until)
      } finally {
        await rig.dispose()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
)
