import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { AGY_HOST_SELECTION } from '../../antigravity/accounts/agy-account-selection'
import { HOUR, NOW } from './automatic-switch-renewal.test-fixture'
import { harness as nativeHarness } from '../../antigravity/accounts/native-account-test-fixtures'
import { storedAntigravityReading } from '../../antigravity/accounts/native-account-usage-schema'
import { agyCooldownKey } from '../../antigravity/accounts/agy-quota-group'
import { DEFAULT_ACCOUNT_COOLDOWN_MS } from '#shared/settings/account-fallback-cooldowns'
import { prepareHostAntigravityRunner } from '../../rate-limits/providers/antigravity/antigravity-usage-host-program'
import { fetchInactiveAntigravityAccountUsage } from '../../rate-limits/providers/antigravity/antigravity-inactive-account-usage'
import {
  createAgyHarness,
  storedAccount,
  SOURCE,
  THIRD,
  FOURTH,
  DESTINATION,
  stopAgyHarnessRateLimits
} from './automatic-antigravity-account-switch.test-fixture'

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

vi.mock('../../rate-limits/providers/antigravity/antigravity-usage-host-program', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  prepareHostAntigravityRunner: vi.fn()
}))
vi.mock(
  '../../rate-limits/providers/antigravity/antigravity-inactive-account-usage',
  async (orig) => ({
    ...(await orig<Record<string, unknown>>()),
    fetchInactiveAntigravityAccountUsage: vi.fn()
  })
)

const recheckCases = [
  'room',
  'removed',
  'timeout',
  'terminal-timeout',
  'menu',
  'terminal-menu',
  'full',
  'darwin',
  'win32',
  'old-agy'
]

it.runIf(process.platform === 'linux').each(recheckCases)(
  'rechecks blocked Antigravity backups in order before giving up (%s)',
  async (mode) => {
    const root = mkdtempSync(join(tmpdir(), 'agy-last-check-'))
    installFakeAppEnvironment({ getPath: () => root })
    vi.stubEnv('AGY_CLI_FORCE_FILE_TOKEN_STORAGE', '1')
    const timeout = mode.endsWith('timeout')
    const finish = Promise.withResolvers<void>()
    try {
      const h = await createAgyHarness(root, {
        withRateLimits: true,
        now: timeout ? () => Math.min(Date.now(), NOW + 14_999) : undefined,
        accounts: [
          storedAccount('a', SOURCE),
          storedAccount('b', DESTINATION),
          storedAccount('c', THIRD),
          storedAccount('d', FOURTH)
        ]
      })
      h.vault().accountOrder = ['a', 'c', 'b', 'd']
      const keys = ['b', 'c', 'd'].map((id) => agyCooldownKey(id, 'gemini'))
      const marks = Object.fromEntries(
        keys.map((key) => [key, NOW + DEFAULT_ACCOUNT_COOLDOWN_MS - HOUR])
      )
      h.settings().accountCooldowns = { antigravity: marks }
      h.settings().accountFallbackCooldowns = {
        antigravity: mode === 'menu' ? { [keys[1]]: marks[keys[1]] } : marks
      }
      const platform =
        mode === 'win32' ? 'win32' : mode === 'darwin' || mode === 'old-agy' ? 'darwin' : 'linux'
      const isolated = platform !== 'linux'
      let native: ReturnType<typeof nativeHarness> | undefined
      if (isolated) {
        // The platform under test cannot use the fixture host's filesystem permissions.
        native = nativeHarness(mode === 'old-agy' ? SOURCE : DESTINATION, {
          keychain: platform === 'darwin',
          ...(platform === 'darwin' ? { cdat: '1' } : {})
        })
        h.service['backend'].read = native.backend.read
        h.service['backend'].write = async (contents, expected, beforeWrite) => {
          beforeWrite?.()
          await native!.backend.write(contents, expected)
        }
        if (native.backend.readWithoutPrompt) {
          h.service['backend'].readWithoutPrompt = native.backend.readWithoutPrompt
        }
        const arch = platform === 'win32' ? 'x64' : 'arm64'
        vi.stubGlobal(
          'process',
          Object.create(process, { platform: { value: platform }, arch: { value: arch } })
        )
        await h.service.readCurrentAccount()
      }
      vi.mocked(prepareHostAntigravityRunner).mockResolvedValue({
        homePath: root,
        env: {},
        platform,
        run: vi.fn(),
        verifyVersion: async () => ({
          supported: true,
          version: mode === 'old-agy' ? '1.6.4' : '1.6.5'
        })
      })
      const seen: string[] = []
      let menu: Promise<void> | undefined
      const entered = Promise.withResolvers<void>()
      vi.mocked(fetchInactiveAntigravityAccountUsage).mockImplementation(async ({ id }) => {
        seen.push(id)
        entered.resolve()
        if (timeout) {
          await h.service.runPromptFreeUsageOp(() => finish.promise)
        }
        if ((mode === 'menu' || mode === 'terminal-menu') && id === 'c') {
          menu = h.rateLimits!.fetchInactiveAntigravityAccountsOnOpen()
        }
        if (mode === 'removed') {
          h.vault().accounts = h.vault().accounts.filter((a) => a.id !== id)
        }
        const usedPercent =
          mode === 'menu' || mode === 'full' || (mode === 'room' && id === 'c') ? 100 : 20
        const weekly = {
          id: 'gemini-weekly',
          name: 'Weekly',
          group: 'Gemini',
          usedPercent,
          resetsAt: NOW + HOUR,
          resetDescription: null,
          windowMinutes: 10080
        }
        const session = { ...weekly, id: 'gemini-5h', windowMinutes: 300 }
        return {
          kind: 'ok',
          limits: {
            provider: 'antigravity',
            updatedAt: NOW,
            status: 'ok',
            error: null,
            weekly,
            session,
            buckets: [session, weekly]
          }
        }
      })
      if (isolated) {
        await h.rateLimits!.fetchInactiveAntigravityAccountsOnOpen()
        await h.rateLimits!.fetchInactiveAntigravityAccountsOnOpen(true)
        expect(seen).toEqual([])
      }
      if (mode === 'darwin' || mode === 'win32') {
        vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
        vi.mocked(native!.backend.read).mockClear()
        const drifted = await h.runSwitch([await h.makeCut('drifted', 'a', 'gemini-4-neon-high')])
        await h.rateLimits!['parts'].antigravity.inactive.pass
        expect(seen).toEqual([])
        expect(drifted).toMatchObject({ reread: 'no_help', reasons: [expect.anything()] })
        if (mode === 'darwin') {
          expect(native!.backend.read).not.toHaveBeenCalled()
        }
        vi.setSystemTime(NOW + 5 * 60_000 + 1_000)
        native!.setNative(SOURCE, '2')
        await h.service.readCurrentAccount()
        if (mode === 'darwin') {
          const accounts = h.vault().accounts.map(({ id, email }) => ({ id, email }))
          AGY_HOST_SELECTION.note({ selectedAccountId: 'c', accounts })
          const stop = AGY_HOST_SELECTION.track('c')
          AGY_HOST_SELECTION.note({ selectedAccountId: 'a', accounts })
          stop()
        }
      }
      const chatCut = await h.makeCut('limit', 'a', 'gemini-4-neon-high')
      const cut = mode.startsWith('terminal-')
        ? {
            ...chatCut,
            record: undefined,
            sourceProof: { kind: 'managed' as const, accountId: 'a' },
            launchedAccountId: 'a',
            subject: {
              kind: 'terminal' as const,
              paneKey: 'p',
              ptyId: 'q',
              model: 'gemini-4-neon-high',
              resumes: true
            }
          }
        : chatCut
      if (timeout) {
        vi.useFakeTimers({ now: NOW })
      }
      const attempt = h.runSwitch([cut])
      await Promise.race([entered.promise, attempt])
      const pass = h.rateLimits!['parts'].antigravity.inactive.pass
      if (timeout) {
        await vi.advanceTimersByTimeAsync(15_000)
      }
      const result = await attempt
      finish.resolve()
      await pass
      await menu
      if (isolated) {
        if (mode === 'old-agy') {
          expect(seen).toEqual([])
          expect(result).toMatchObject({ reread: 'no_help' })
          return
        }
        const target = mode === 'darwin' ? 'b' : 'c'
        expect(h.vault().selectedAccountId).toBe(target)
        expect(seen).toEqual([target])
        expect(result).toMatchObject({ reread: 'helped', movedTo: `${target}@example.invalid` })
        const moved = h.vault().accounts.find((a) => a.id === target)!
        const reading = moved.usage![0]
        expect(reading.source).toBe('active')
        const old = { ...moved, usage: [{ ...reading, source: 'inactive' as const }] }
        expect(storedAntigravityReading(old, reading.target, 'darwin')).toBeNull()
        return
      }
      if (mode === 'room' || mode === 'terminal-menu') {
        expect(result).toMatchObject({
          reread: 'helped',
          movedTo: mode === 'terminal-menu' ? 'c@example.invalid' : 'b@example.invalid'
        })
      } else {
        expect(result).toMatchObject({
          reread: timeout ? 'timeout' : 'no_help',
          reasons: [timeout ? { reason: 'all-cooling-down' } : expect.anything()]
        })
      }
      expect(seen).toEqual(
        mode === 'terminal-menu'
          ? ['c', 'a', 'b', 'd']
          : mode === 'menu' || mode === 'full'
            ? ['c', 'b', 'd']
            : mode === 'room'
              ? ['c', 'b']
              : ['c']
      )
      if (timeout) {
        expect(h.vault().accounts.find((a) => a.id === 'c')?.usage?.[0].rateLimits.updatedAt).toBe(
          NOW
        )
      }
      expect(h.rateLimits!.readOtherAccounts('antigravity', new Set(['b']))).toBeUndefined()
    } finally {
      finish.resolve()
      AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
      vi.unstubAllGlobals()
      vi.unstubAllEnvs()
      stopAgyHarnessRateLimits()
      vi.mocked(prepareHostAntigravityRunner).mockReset()
      vi.mocked(fetchInactiveAntigravityAccountUsage).mockReset()
      rmSync(root, { recursive: true, force: true })
    }
  }
)
