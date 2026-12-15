import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import {
  createCodexAccountRecord,
  createManagedAuth,
  createCodexAuthJson
} from '../../codex-accounts/runtime-home/runtime-home-service-test-harness'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import {
  automaticSwitchCutIdentity,
  MANAGED_ACCOUNT_LANES,
  switchAccountAfterLimit
} from './automatic-account-switch'

const NOW = 1_800_000_000_000
const HOUR = 60 * 60_000

it.each(['committed', 'rejected'])(
  'releases the sweep at its deadline and reconciles a late %s pin write',
  async (outcome) => {
    const root = await mkdtemp(join(tmpdir(), 'orca-switch-pin-'))
    try {
      installFakeAppEnvironment({ getPath: () => root })
      let settings = getDefaultSettings(root)
      settings.automaticAccountSwitching = true
      settings.codexManagedAccounts = ['spent', 'backup'].map((id) => {
        const email = `${id}@example.test`
        return createCodexAccountRecord(
          id,
          email,
          id,
          createManagedAuth(root, id, createCodexAuthJson(email, id, 'fixture'))
        )
      })
      const home = {
        variable: 'CODEX_HOME',
        path: settings.codexManagedAccounts[0].managedHomePath,
        roundRobinAccountId: 'spent'
      }
      const dir = join(home.path, 'sessions', '2026', '12', '07')
      await mkdir(dir, { recursive: true })
      const transcript = join(dir, 'rollout-2026-12-07T00-00-00-limit.jsonl')
      await writeFile(transcript, '{}\n')
      const cut = {
        id: 'chat',
        home,
        cut: {
          chain: 0,
          fence: 1,
          turnItemId: 'limit',
          turnEndedAt: NOW - 1000,
          resetsAt: NOW + HOUR
        }
      }
      const record = agentSessionRecordFixture({
        sessionId: cut.id,
        provider: 'codex',
        accountHome: home
      })
      const entered = Promise.withResolvers<void>()
      const writer = Promise.withResolvers<void>()
      vi.useFakeTimers()
      vi.setSystemTime(NOW)
      const sweep = switchAccountAfterLimit(
        {
          provider: 'codex',
          cuts: [{ ...cut, record }],
          isCurrent: () => true,
          commitAtCut: async (_cut, run) => run(),
          movePin: (accountId, path, check) => {
            check()
            entered.resolve()
            return writer.promise.then(() => ({
              ...record,
              accountHome: { ...home, roundRobinAccountId: accountId, path }
            }))
          }
        },
        {
          lane: MANAGED_ACCOUNT_LANES.codex,
          settings: () => settings,
          saveState: (patch) => {
            settings = { ...settings, ...patch }
          },
          rateLimits: null,
          launchEnv: () => ({}),
          launchHome: async () => home,
          transcript: async () => transcript,
          canPrepare: () => true,
          select: () => {
            throw new Error('Unexpected desktop selection')
          },
          now: Date.now
        }
      )
      await entered.promise
      await vi.advanceTimersByTimeAsync(16_000)
      expect(await sweep).toBeUndefined()
      expect(settings.accountCooldowns?.codex?.spent).toBeUndefined()
      settings = { ...settings, accountCooldowns: { codex: { other: NOW + HOUR } } }
      if (outcome === 'committed') {
        writer.resolve()
      } else {
        writer.reject(new Error('journal unavailable'))
      }
      await vi.advanceTimersByTimeAsync(0)
      expect(settings.accountCooldowns?.codex).toEqual(
        outcome === 'committed' ? { spent: NOW + HOUR, other: NOW + HOUR } : { other: NOW + HOUR }
      )
      expect(settings.automaticAccountSwitchHandledCuts?.codex ?? []).toEqual(
        outcome === 'committed' ? [automaticSwitchCutIdentity(cut.id, cut.cut)] : []
      )
    } finally {
      vi.useRealTimers()
      await rm(root, { recursive: true, force: true })
    }
  }
)
