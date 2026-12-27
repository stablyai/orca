import { CodexAccountSelection } from '../../codex-accounts/account-management/codex-account-selection'
import { createRenewalRig } from './automatic-switch-renewal.test-fixture'
import { makeReading } from './automatic-switch.test-fixture'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { CodexManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { installClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import {
  createManagedAuth,
  encodeJwtPart
} from '../../codex-accounts/runtime-home/runtime-home-service-test-harness'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { fetchInactiveClaudeAccountUsage } from '../../rate-limits/providers/claude/claude-managed-account-usage'
import { fetchCodexRateLimits } from '../../rate-limits/providers/codex/codex-fetcher'
import { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import {
  MANAGED_ACCOUNT_LANES,
  switchAccountAfterLimit,
  type AutomaticAccountSwitchCut
} from './automatic-account-switch'

vi.mock('../../rate-limits/providers/grok/grok-auth', () => ({
  readGrokAuthSession: () => ({ status: 'missing' })
}))
vi.mock('../../rate-limits/providers/claude/claude-managed-account-usage', () => ({
  fetchInactiveClaudeAccountUsage: vi.fn()
}))
vi.mock('../../rate-limits/providers/codex/codex-fetcher', () => ({
  fetchCodexRateLimits: vi.fn()
}))
vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: async () => false
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))

const NOW = 1_800_000_000_000
const HOUR = 60 * 60_000

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.mocked(fetchCodexRateLimits).mockReset()
  vi.mocked(fetchInactiveClaudeAccountUsage).mockReset()
  installClaudeProfileRouter(undefined)
})

function codexSubscription(email: string, accountId: string): string {
  const idToken = [
    encodeJwtPart({ alg: 'none', typ: 'JWT' }),
    encodeJwtPart({
      email,
      'https://api.openai.com/auth': { workspace_account_id: `ws-${accountId}` }
    }),
    ''
  ].join('.')
  return JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      account_id: `provider-${accountId}`,
      access_token: 'fixture-access',
      refresh_token: 'fixture-refresh',
      id_token: idToken
    }
  })
}

function makeCodexFixture(root: string, ids: readonly string[], sourceHome?: string) {
  installFakeAppEnvironment({ getPath: () => root })
  const accounts: CodexManagedAccount[] = ids.map((id) => ({
    id,
    email: `${id}@example.test`,
    managedHomePath: createManagedAuth(root, id, codexSubscription(`${id}@example.test`, id)),
    providerAccountId: `provider-${id}`,
    workspaceAccountId: `ws-${id}`,
    workspaceLabel: null,
    createdAt: NOW - HOUR,
    updatedAt: NOW - HOUR,
    lastAuthenticatedAt: NOW - HOUR
  }))
  const rolloutDir = join(sourceHome ?? accounts[0].managedHomePath, 'sessions', '2026', '12', '07')
  mkdirSync(rolloutDir, { recursive: true })
  const transcriptPath = join(rolloutDir, 'rollout-2026-12-07T00-00-00-fixture.jsonl')
  writeFileSync(transcriptPath, '{}\n')
  const settings = {
    ...getDefaultSettings(root),
    automaticAccountSwitching: true,
    codexManagedAccounts: accounts,
    activeCodexManagedAccountId: ids[0],
    activeCodexManagedAccountIdsByRuntime: { host: ids[0], wsl: {} },
    providerAccountOrder: { codex: [...ids] }
  }
  return { settings, accounts, transcriptPath }
}

function makeCut(homePath: string, turnItemId: string, now: number): AutomaticAccountSwitchCut {
  const home = { variable: 'CODEX_HOME' as const, path: homePath }
  return {
    id: 'chat-1',
    record: agentSessionRecordFixture({
      sessionId: 'chat-1',
      provider: 'codex',
      accountHome: home
    }),
    home,
    cut: {
      chain: 0,
      fence: 1,
      turnItemId,
      turnEndedAt: now - 1_000,
      resetsAt: now + HOUR
    }
  }
}

it('ban-safety proof: zero switch-driven HTTP, CLI shim, or credential writes; manual pick & late rollback', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-auto-switch-ban-safety-'))
  const shimBin = join(root, 'bin')
  const shimLog = join(root, 'cli-invocations.log')
  mkdirSync(shimBin, { recursive: true })
  for (const bin of ['agy', 'codex', 'claude']) {
    writeFileSync(join(shimBin, bin), `#!/bin/sh\necho "${bin} $*" >> "${shimLog}"\nexit 1\n`, {
      mode: 0o755
    })
  }
  let httpHits = 0
  const server = createServer((_req, res) => {
    httpHits += 1
    res.writeHead(500).end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  const baseUrl = `http://127.0.0.1:${addr && typeof addr === 'object' ? addr.port : 0}`
  const rl = new RateLimitService()
  try {
    const fixture = makeCodexFixture(root, ['a', 'b', 'c'])
    const authBPath = join(fixture.accounts[1].managedHomePath, 'auth.json')
    const authBefore = readFileSync(authBPath, 'utf8')
    rl.setProviderUsagePolicyResolver(() => 'enabled')
    const codexFetch = vi.spyOn(rl['parts'].queue, 'fetchCodex').mockResolvedValue(undefined)
    const claudeFetch = vi.spyOn(rl['parts'].queue, 'fetchClaude').mockResolvedValue(undefined)
    const agyFetch = vi.spyOn(rl['parts'].antigravity.lane, 'fetch').mockResolvedValue(undefined)
    let settings = fixture.settings
    const runBanSwitch = (
      turnId: string,
      now: () => number,
      over: Partial<Parameters<typeof switchAccountAfterLimit>[1]>
    ) =>
      switchAccountAfterLimit(
        {
          provider: 'codex',
          cuts: [makeCut(fixture.accounts[0].managedHomePath, turnId, now())],
          isCurrent: () => true,
          commitAtCut: (_t, run) => run()
        },
        {
          lane: MANAGED_ACCOUNT_LANES.codex,
          settings: () => settings,
          saveState: (patch) => {
            settings = { ...settings, ...patch }
          },
          rateLimits: rl,
          launchEnv: () => ({
            PATH: `${shimBin}:${process.env.PATH ?? ''}`,
            OPENAI_BASE_URL: baseUrl,
            ANTHROPIC_BASE_URL: baseUrl
          }),
          launchHome: async () => ({
            variable: 'CODEX_HOME',
            path: fixture.accounts[0].managedHomePath
          }),
          transcript: async () => fixture.transcriptPath,
          canPrepare: () => true,
          select: vi.fn(),
          now,
          ...over
        }
      )
    expect(
      await runBanSwitch('turn-ban', () => NOW, {
        select: async (id, beforeCommit) => {
          beforeCommit(() => true)
          await rl.refreshForCodexAccountChange('a', undefined, { skipFetch: true })
          await rl.refreshForClaudeAccountChange('a', undefined, { skipFetch: true })
          await rl.refreshForAntigravityAccountChange(undefined, { skipFetch: true })
          return { activeAccountId: id }
        }
      })
    ).toMatchObject({ movedTo: 'b@example.test' })
    expect([httpHits, readFileSync(authBPath, 'utf8')]).toEqual([0, authBefore])
    expect(() => readFileSync(shimLog, 'utf8')).toThrow()
    expect([codexFetch, claudeFetch, agyFetch].every((s) => s.mock.calls.length === 0)).toBe(true)
    expect(
      await runBanSwitch('turn-manual-race', () => NOW + 1_000, {
        launchHome: async () => {
          settings = {
            ...settings,
            activeCodexManagedAccountId: 'c',
            activeCodexManagedAccountIdsByRuntime: { host: 'c', wsl: {} }
          }
          return { variable: 'CODEX_HOME', path: fixture.accounts[0].managedHomePath }
        }
      })
    ).toBeUndefined()
    expect(settings.activeCodexManagedAccountId).toBe('c')
    agyFetch.mockImplementationOnce(() => new Promise(() => {}))
    await rl.refreshForAntigravityAccountChange(undefined)
    let rejectLateSelect!: (err: Error) => void
    let clockNow = NOW + 2_000
    settings = makeCodexFixture(root, ['a', 'b', 'c']).settings
    expect(
      await runBanSwitch('turn-late-reject', () => clockNow, {
        select: (_id, beforeCommit) => {
          beforeCommit(() => true)
          clockNow += 20_000
          return new Promise((_res, rej) => {
            rejectLateSelect = rej
          })
        }
      })
    ).toBeUndefined()
    expect(settings.accountCooldowns?.codex?.['v1:m:a:all']).toBeGreaterThan(NOW)
    rejectLateSelect(new Error('late pre-publish failure'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(settings.accountCooldowns?.codex?.['v1:m:a:all']).toBeUndefined()
  } finally {
    rl.stop()
    server.close()
    rmSync(root, { recursive: true, force: true })
  }
})

it.each(['claude', 'codex'] as const)(
  'keeps %s limits across automatic selection until reset or a different login',
  async (provider) => {
    const t = await createRenewalRig(provider, ['a', 'b', 'c'], 'a', {})
    try {
      const s = t.rateLimits
      const cache =
        provider === 'claude' ? s['parts'].inactiveClaude.cache : s['parts'].inactiveCodex.cache
      const until = NOW + HOUR
      const b = makeReading(provider, 'b', {
        session: [5, NOW - 1],
        weekly: [100, until],
        updatedAt: NOW - 1000
      })
      if (provider === 'claude') {
        b.fableWeekly = b.weekly
        b.weekly = null
        b.usageMetadata = { ...b.usageMetadata, authProvenance: 'profile:b' }
      }
      cache.set('b', b)
      t.readLive(100, until)
      t.readInactive('c', 100, until, NOW)
      vi.spyOn(Date, 'now').mockReturnValue(NOW)
      await expect(
        t.select('b', () => {
          throw new Error('superseded')
        })
      ).rejects.toThrow('superseded')
      expect(s.usageReading(provider)?.usageMetadata?.readingAccount?.accountId).toBe('a')
      await t.select('b', () => {})
      expect((await s.getState())[provider]).toMatchObject({
        session: null,
        updatedAt: NOW - 1000,
        usageMetadata: { readingAccount: { accountId: 'b' } }
      })
      if (provider === 'claude') {
        s.setAccountUsageDeltasEnabled(() => true)
        s.setLiveUsageAccountResolver(() => ({
          account: { accountId: 'b', runtime: 'host', wslDistro: null },
          credentialRevision: 1,
          selectedOnHost: true
        }))
        const home = t.launchHome().path
        s.bindClaudeRateLimits(home, 'b')!({
          configDir: home,
          sessionId: 'opus',
          fiveHour: { used_percentage: 5, resets_at: until },
          sevenDay: null
        })
        expect((await s.getState()).claude?.session?.usedPercent).toBe(5)
        expect(t.targetHold('b', 'claude-opus-4-8', NOW)).toBeUndefined()
      }
      expect(t.targetHold('b', 'claude-fable-5', NOW)).toBe(until)
      const changed = { lastAuthenticatedAt: NOW + 1 }
      const settings = t.settings()
      t.updateSettings({
        claudeManagedAccounts: settings.claudeManagedAccounts.map((a) =>
          a.id === 'c' ? { ...a, ...changed } : a
        ),
        codexManagedAccounts: settings.codexManagedAccounts.map((a) =>
          a.id === 'c' ? { ...a, ...changed } : a
        )
      })
      await t.select('c', () => {})
      expect((await s.getState())[provider]).toBeNull()
    } finally {
      await t.dispose()
    }
  }
)

it.each(['before', 'during'])(
  "drops a Codex account's usage once its folder holds another login (%s the switch)",
  async (when) => {
    const t = await createRenewalRig('codex', ['a', 'b'], 'a', {})
    try {
      vi.spyOn(Date, 'now').mockReturnValue(NOW)
      t.readInactive('b', 40, NOW + HOUR, NOW)
      let replaced = when === 'before'
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only host listing and selection run.
      const selection: CodexAccountSelection = new CodexAccountSelection({
        store: { getSettings: t.settings, updateSettings: t.updateSettings },
        rateLimits: t.rateLimits,
        lifecycle: {},
        configMirror: {
          safeSyncToManagedHomes: async () => {
            if (!replaced) {
              replaced = true
              await selection.list()
            }
          }
        },
        runtimeHome: { syncForCurrentSelection: () => {} },
        readIdentityFromHostHome: (_home: string, id: string) =>
          id === 'b' && replaced
            ? { providerAccountId: 'other', email: 'other@example.test' }
            : { providerAccountId: id, email: `${id}@example.test` },
        resolveSystemDefault: async () => null
      } as unknown as ConstructorParameters<typeof CodexAccountSelection>[0])
      await selection.list()
      await selection.select('b', undefined, () => {})
      expect(t.rateLimits.usageReading('codex')).toBeNull()
    } finally {
      await t.dispose()
    }
  }
)

it("drops a Codex reading still running when its folder's login changes", async () => {
  const t = await createRenewalRig('codex', ['a', 'b'], 'a', {})
  try {
    vi.spyOn(Date, 'now').mockReturnValue(NOW)
    const answer = Promise.withResolvers<ReturnType<typeof makeReading>>()
    vi.mocked(fetchCodexRateLimits).mockReturnValueOnce(answer.promise)
    const read = t.rateLimits.fetchInactiveCodexAccountsOnOpen()
    await vi.waitFor(() => expect(fetchCodexRateLimits).toHaveBeenCalledTimes(1))
    t.rateLimits.evictInactiveCodexCache('b')
    answer.resolve(makeReading('codex', 'b', { weekly: [40, NOW + HOUR], updatedAt: NOW }))
    await read
    expect(t.rateLimits.cachedAccountUsage('codex', true).size).toBe(0)
  } finally {
    await t.dispose()
  }
})
