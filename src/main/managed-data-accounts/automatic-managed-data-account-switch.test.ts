import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ManagedDataAccountProvider } from '../../shared/agent-accounts/managed-account-types'
import type { AgentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { writeSecureFile } from '../../shared/secure-storage/secure-file'
import { normalizePausedAccounts } from '../../shared/settings/paused-accounts'
import type { AutomaticAccountSwitchCut } from '../providers/accounts/automatic-switch-adapter'
import type { AccountSwitchSettings } from '../providers/accounts/automatic-switch-reason'
import { createManagedDataSwitchAdapter } from './automatic-managed-data-account-switch'
import { ManagedDataAccountService } from './service'

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const C = '33333333-3333-4333-8333-333333333333'
const NOW = 1_800_000_000_000
const RESET = NOW + 3_600_000

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-data-account-switch-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function harness(
  provider: ManagedDataAccountProvider,
  accounts: { id: string; label: string; integrations: string[] }[]
) {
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
  const adapter = createManagedDataSwitchAdapter(provider, provider, provider, {
    settings: () => state.settings,
    saveState: (patch) => {
      state.settings = { ...state.settings, ...patch }
    },
    service: () => service,
    stateKey: () => '',
    now: () => NOW
  })
  const limited = (home: AgentSessionAccountHome, model = 'anthropic/model', id = 'chat-1') => ({
    id,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the adapter reads only the record's model.
    record: { options: { model } } as unknown as AutomaticAccountSwitchCut['record'],
    cut: {
      turnItemId: `${id}-turn`,
      resetsAt: RESET,
      turnEndedAt: NOW - 1_000,
      chain: 0,
      fence: 1
    },
    home
  })
  const run = (
    home: AgentSessionAccountHome | AutomaticAccountSwitchCut[],
    commitAtCut = <T>(_cut: AutomaticAccountSwitchCut, go: () => Promise<T>) => go()
  ) =>
    adapter.switch({
      provider,
      hostId: 'local',
      cuts: Array.isArray(home) ? home : [limited(home)],
      isCurrent: () => true,
      commitAtCut
    })
  return { service, state, run, limited }
}

const openCodeProfiles = [
  { id: A, label: 'Work', integrations: ['anthropic'] },
  { id: B, label: 'Spare without Anthropic', integrations: ['openai'] },
  { id: C, label: 'Personal', integrations: ['anthropic'] }
]
const onProfile = (id: string): AgentSessionAccountHome => ({
  kind: 'opencode',
  locator: { kind: 'managed', managedProfileId: id }
})

// Selecting a profile writes owner-only metadata, which needs the Windows ACL addon CI lacks.
describe.skipIf(process.platform === 'win32')(
  'automatic profile switch for profile-store agents',
  () => {
    it('moves new OpenCode chats to the next usable profile once, and the limited chat stays', async () => {
      const { service, state, run } = harness('opencode', openCodeProfiles)

      const first = await run(onProfile(A))

      expect(service.list('opencode').activeAccountId).toBe(C)
      expect(state.settings.accountCooldowns?.opencode).toEqual({ [A]: RESET })
      expect(state.settings.automaticAccountSwitchHandledCuts?.opencode).toHaveLength(1)
      expect(first && 'reasons' in first ? first.reasons.map((r) => r.profiles) : null).toEqual([
        { from: 'Work', to: 'Personal' }
      ])

      expect(await run(onProfile(A))).toBeUndefined()
      expect(service.list('opencode').activeAccountId).toBe(C)
      expect(state.settings.accountCooldowns?.opencode).toEqual({ [A]: RESET })
    })

    it('leaves the selection alone when a person picked another profile first', async () => {
      const { service, state, run } = harness('opencode', openCodeProfiles)

      const result = await run(onProfile(A), async (_cut, go) => {
        await service.select('opencode', B)
        return go()
      })

      expect(result).toBeUndefined()
      expect(service.list('opencode').activeAccountId).toBe(B)
      expect(state.settings.accountCooldowns?.opencode ?? {}).toEqual({})
    })

    it('skips paused profiles and is not blocked by a limited chat no other profile can run', async () => {
      const { service, state, run, limited } = harness('opencode', [
        { id: A, label: 'Work', integrations: ['anthropic', 'openai'] },
        { id: B, label: 'Paused', integrations: ['anthropic'] },
        { id: C, label: 'Personal', integrations: ['anthropic'] }
      ])
      state.settings = {
        ...state.settings,
        pausedAccounts: normalizePausedAccounts({ opencode: [B] })
      }

      await run([limited(onProfile(A), 'openai/model', 'chat-1'), limited(onProfile(A))])

      expect(service.list('opencode').activeAccountId).toBe(C)
    })

    it('charges a Devin limit to the profile whose data folder the chat launched in', async () => {
      const { service, state, run } = harness('devin', [
        { id: A, label: 'Devin work', integrations: ['devin'] },
        { id: B, label: 'Devin personal', integrations: ['devin'] }
      ])

      await run({ variable: 'APPDATA', path: join(root, 'devin', A, 'data') })

      expect(service.list('devin').activeAccountId).toBe(B)
      expect(state.settings.accountCooldowns?.devin).toEqual({ [A]: RESET })
    })
  }
)
