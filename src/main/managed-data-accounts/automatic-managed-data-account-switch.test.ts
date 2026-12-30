import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { writeSecureFile } from '#shared/secure-storage/secure-file'
import type { AutomaticAccountSwitchCut } from '../providers/accounts/automatic-switch-adapter'
import type { AccountSwitchSettings } from '../providers/accounts/automatic-switch-reason'
import {
  createManagedDataSwitchAdapter,
  type ManagedDataSwitchDeps
} from './automatic-managed-data-account-switch'
import { ManagedDataAccountService } from './service'

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const C = '33333333-3333-4333-8333-333333333333'
const D = '44444444-4444-4444-8444-444444444444'
const E = '55555555-5555-4555-8555-555555555555'
const NOW = 1_800_000_000_000
const RESET = NOW + 3_600_000

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-data-account-switch-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const accounts = [
  { id: A, label: 'Work', integrations: ['anthropic'] },
  { id: B, label: 'Spare without Anthropic', integrations: ['openai'] },
  { id: C, label: 'Personal', integrations: ['anthropic'] },
  { id: D, label: 'Current', integrations: ['anthropic'] },
  { id: E, label: 'Last', integrations: ['anthropic'] }
]

async function harness() {
  const provider = 'opencode'
  for (const { id } of accounts) {
    mkdirSync(join(root, provider, id, 'data'), { recursive: true })
  }
  writeSecureFile(
    join(root, provider, 'accounts.json'),
    JSON.stringify({
      accounts: accounts.map((a, i) => ({ ...a, createdAt: i })),
      activeAccountId: accounts[0].id
    })
  )
  const service = new ManagedDataAccountService(root)
  const state = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the adapter reads only the switch fields these tests set.
    settings: { automaticAccountSwitching: true } as AccountSwitchSettings
  }
  const hooks: { beforeSelect?: () => void } = {}
  const watched: ReturnType<ManagedDataSwitchDeps['service']> = {
    list: (...args) => service.list(...args),
    environmentForAccount: (...args) => service.environmentForAccount(...args),
    onChanged: (...args) => service.onChanged(...args),
    select: (...args) => {
      hooks.beforeSelect?.()
      return service.select(...args)
    }
  }
  const adapter = createManagedDataSwitchAdapter(provider, provider, {
    settings: () => state.settings,
    saveState: (patch) => {
      state.settings = { ...state.settings, ...patch }
    },
    service: () => watched,
    stateKey: () => '',
    now: () => NOW
  })
  const run = (home: AgentSessionAccountHome) =>
    adapter.switch({
      provider,
      hostId: 'local',
      cuts: [
        {
          id: 'chat-1',
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the adapter reads only the record's model.
          record: {
            options: { model: 'anthropic/model' }
          } as unknown as AutomaticAccountSwitchCut['record'],
          cut: {
            turnItemId: 'chat-1-turn',
            resetsAt: RESET,
            turnEndedAt: NOW - 1_000,
            chain: 0,
            fence: 1
          },
          home
        }
      ],
      isCurrent: () => true,
      commitAtCut: (_cut, go) => go()
    })
  return { service, state, run, hooks, adapter }
}

const onProfile = (id: string): AgentSessionAccountHome => ({
  kind: 'opencode',
  locator: { kind: 'managed', managedProfileId: id }
})

// Selecting a profile writes owner-only metadata, which needs the Windows ACL addon CI lacks.
describe.skipIf(process.platform === 'win32')(
  'automatic profile switch for profile-store agents',
  () => {
    it('restarts fixed priority from the top after a failed login and keeps the model integration', async () => {
      const { service, state, run, adapter } = await harness()
      await service.select('opencode', D)
      state.settings.automaticAccountSwitchStrategy = 'fixed'
      state.settings.pausedAccounts = { opencode: [A] }
      await run(onProfile(D))
      expect(service.list('opencode').activeAccountId).toBe(C)
      state.settings = { ...state.settings, pausedAccounts: {} }
      await service.markSignedOut('opencode', C, NOW)
      await adapter.hopAfterSignOut(C)
      expect(service.list('opencode').activeAccountId).toBe(A)
    })

    it.each(['signed out', 'removed'])(
      'leaves the cut pending when the fixed-priority target is %s before selection',
      async (change) => {
        const { service, state, run } = await harness()
        await service.select('opencode', D)
        state.settings.automaticAccountSwitchStrategy = 'fixed'
        const invalidate =
          change === 'removed'
            ? service.remove('opencode', A)
            : service.markSignedOut('opencode', A, NOW)
        await Promise.all([invalidate, run(onProfile(D))])
        expect(service.list('opencode').activeAccountId).toBe(D)
        await run(onProfile(D))
        expect(service.list('opencode').activeAccountId).toBe(C)
      }
    )

    it.each(['signed out', 'removed'])(
      'skips a profile %s while recovery waits',
      async (change) => {
        const { service, run, adapter } = await harness()
        await run(onProfile(A))
        expect(service.list('opencode').activeAccountId).toBe(C)
        await service.markSignedOut('opencode', C, NOW)
        const invalidate =
          change === 'removed'
            ? service.remove('opencode', D)
            : service.markSignedOut('opencode', D, NOW)
        await Promise.all([invalidate, adapter.hopAfterSignOut(C)])
        expect(service.list('opencode').activeAccountId).toBe(E)
      }
    )

    it.each<{ change: string; edits: Partial<AccountSwitchSettings>[]; expected: string }>([
      {
        change: 'an order change',
        edits: [{ automaticAccountSwitchStrategy: 'rotation' }],
        expected: E
      },
      {
        change: 'pausing the first choice',
        edits: [{ pausedAccounts: { opencode: [A] } }],
        expected: E
      },
      {
        change: 'a cooldown on the first choice',
        edits: [{ accountCooldowns: { opencode: { [A]: RESET, [D]: RESET } } }],
        expected: E
      },
      {
        change: 'disabling automatic switching',
        edits: [{ automaticAccountSwitching: false }],
        expected: C
      },
      {
        change: 'two successive order changes',
        edits: [
          { automaticAccountSwitchStrategy: 'rotation' },
          { automaticAccountSwitchStrategy: 'fixed' }
        ],
        expected: A
      }
    ])('rechecks a queued sign-out hop after $change', async ({ edits, expected }) => {
      const { service, state, run, adapter, hooks } = await harness()
      await service.select('opencode', D)
      state.settings.automaticAccountSwitchStrategy = 'fixed'
      state.settings.pausedAccounts = { opencode: [A] }
      await run(onProfile(D))
      expect(service.list('opencode').activeAccountId).toBe(C)
      await service.markSignedOut('opencode', C, NOW)
      state.settings = { ...state.settings, pausedAccounts: {} }
      const pending = [...edits]
      hooks.beforeSelect = () => {
        const edit = pending.shift()
        if (edit) {
          state.settings = { ...state.settings, ...edit }
        }
      }
      await adapter.hopAfterSignOut(C)
      expect(service.list('opencode').activeAccountId).toBe(expected)
    })
  }
)
