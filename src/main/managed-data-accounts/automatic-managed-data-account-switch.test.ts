import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ManagedDataAccountProvider } from '../../shared/agent-accounts/managed-account-types'
import type { AgentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { writeSecureFile } from '../../shared/secure-storage/secure-file'
import { normalizePausedAccounts } from '../../shared/settings/paused-accounts'
import type {
  AutomaticAccountSwitchCut,
  AutomaticSwitchAdapter
} from '../providers/accounts/automatic-switch-adapter'
import { switchBatches } from '../native-chat/agent-session-wire/recovery/structured-agent-session-account-switch-controller'
import type { AccountSwitchSettings } from '../providers/accounts/automatic-switch-reason'
import {
  createManagedDataSwitchAdapter,
  type ManagedDataSwitchDeps
} from './automatic-managed-data-account-switch'
import { ManagedDataAccountService } from './service'
import {
  launchDataHome,
  profileOfHome,
  ProfileSignInEvidenceStore
} from './profile-sign-in-evidence'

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

async function harness(
  provider: ManagedDataAccountProvider,
  accounts: {
    id: string
    label: string
    integrations: string[]
    /** What Orca saw: signed in running these integrations (default), signed out, or nothing. */
    seen?: 'signed-out' | 'unknown'
  }[]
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
  const evidence = new ProfileSignInEvidenceStore(root)
  for (const { id, integrations, seen } of accounts) {
    if (seen !== 'unknown') {
      for (const integration of integrations) {
        await evidence.note(provider, id, { signedIn: true, integration }, 1)
      }
    }
    if (seen === 'signed-out') {
      await evidence.note(provider, id, { signedIn: false }, 2)
    }
  }
  const state = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the adapter reads only the switch fields these tests set.
    settings: { automaticAccountSwitching: true } as AccountSwitchSettings,
    now: NOW,
    evidence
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
    evidence: (key) => state.evidence.read(key),
    evidenceRevision: () => state.evidence.revision,
    stateKey: () => '',
    now: () => state.now
  })
  const limited = (
    home: AgentSessionAccountHome,
    model = 'anthropic/model',
    id = 'chat-1',
    resetsAt = RESET
  ) => ({
    id,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the adapter reads only the record's model.
    record: { options: { model } } as unknown as AutomaticAccountSwitchCut['record'],
    cut: {
      turnItemId: `${id}-turn`,
      resetsAt,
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
  return { service, state, run, limited, hooks, evidence }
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
      const { service, state, run } = await harness('opencode', openCodeProfiles)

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
      const { service, state, run } = await harness('opencode', openCodeProfiles)

      const result = await run(onProfile(A), async (_cut, go) => {
        await service.select('opencode', B)
        return go()
      })

      expect(result).toBeUndefined()
      expect(service.list('opencode').activeAccountId).toBe(B)
      expect(state.settings.accountCooldowns?.opencode ?? {}).toEqual({})
    })

    it('skips paused profiles and is not blocked by a limited chat no other profile can run', async () => {
      const { service, state, run, limited } = await harness('opencode', [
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

    it('never picks a profile with its own current limit, and every limit on a profile keeps it cooling', async () => {
      const { service, state, run, limited } = await harness('opencode', [
        { id: A, label: 'Work', integrations: ['anthropic'] },
        { id: B, label: 'Also limited', integrations: ['anthropic'] },
        { id: C, label: 'Personal', integrations: ['anthropic'] }
      ])
      const LATER = RESET + 3_600_000

      await run([limited(onProfile(A)), limited(onProfile(B), 'anthropic/model', 'chat-2', LATER)])
      expect(service.list('opencode').activeAccountId).toBe(C)
      expect(state.settings.accountCooldowns?.opencode).toEqual({ [A]: RESET, [B]: LATER })

      // An OpenCode 2 chat limited on Work in the same sweep extends Work's cooldown.
      const opencode2 = [limited(onProfile(A), 'anthropic/model', 'chat-3', LATER)]
      await run(opencode2)
      expect(state.settings.accountCooldowns?.opencode).toEqual({ [A]: LATER, [B]: LATER })
      // Its note can still be written again; the settings are not rewritten.
      const settled = state.settings
      expect(await run(opencode2)).toMatchObject({ reasons: [{ reason: 'stays-on-profile' }] })
      expect(state.settings).toBe(settled)
    })

    it('keeps the selection when the limit resets while the switch waits its turn', async () => {
      const { service, state, run, hooks } = await harness('opencode', openCodeProfiles)
      hooks.beforeSelect = () => {
        state.now = RESET + 1
      }

      expect(await run(onProfile(A))).toBeUndefined()
      expect(service.list('opencode').activeAccountId).toBe(A)
    })

    it('keeps the selection when a pause lands while the switch waits its turn', async () => {
      const { service, state, run, hooks } = await harness('opencode', openCodeProfiles)
      hooks.beforeSelect = () => {
        state.settings = {
          ...state.settings,
          pausedAccounts: normalizePausedAccounts({ opencode: [C] })
        }
      }

      expect(await run(onProfile(A))).toBeUndefined()
      expect(service.list('opencode').activeAccountId).toBe(A)
      expect(state.settings.accountCooldowns?.opencode ?? {}).toEqual({})
    })

    it('picks only a profile seen signed in and running the model; unknown and signed out are skipped', async () => {
      const { service, state, run, limited, evidence } = await harness('opencode', [
        { id: A, label: 'Work', integrations: ['anthropic'] },
        { id: B, label: 'Signed out', integrations: ['anthropic'], seen: 'signed-out' },
        { id: C, label: 'Never used here', integrations: ['anthropic'], seen: 'unknown' }
      ])

      expect(await run(onProfile(A))).toMatchObject({ reasons: [{ reason: 'could-not-check' }] })
      // A chat whose model names no provider can't be matched to any profile either.
      expect(await run([limited(onProfile(A), 'default', 'chat-2')])).toMatchObject({
        reasons: [{ reason: 'could-not-check' }]
      })
      expect(service.list('opencode').activeAccountId).toBe(A)
      expect(state.settings.accountCooldowns?.opencode ?? {}).toEqual({})

      // A later successful turn on the signed-out profile makes it usable again.
      await evidence.note('opencode', B, { signedIn: true, integration: 'anthropic' }, 3)
      await run(onProfile(A))
      expect(service.list('opencode').activeAccountId).toBe(B)
    })

    it('never picks a Devin profile Orca has not seen signed in', async () => {
      const { service, run } = await harness('devin', [
        { id: A, label: 'Devin work', integrations: ['devin'] },
        { id: B, label: 'Devin personal', integrations: ['devin'], seen: 'unknown' }
      ])

      await run({ variable: 'XDG_DATA_HOME', path: join(root, 'devin', A, 'data') })

      expect(service.list('devin').activeAccountId).toBe(A)
    })

    it('counts nothing when a person already picked the same profile', async () => {
      const { service, state, run } = await harness('opencode', openCodeProfiles)

      const result = await run(onProfile(A), async (_cut, go) => {
        await service.select('opencode', C)
        return go()
      })

      expect(result).toBeUndefined()
      expect(service.list('opencode').activeAccountId).toBe(C)
      expect(state.settings.accountCooldowns?.opencode ?? {}).toEqual({})
      expect(state.settings.automaticAccountSwitchHandledCuts?.opencode ?? []).toEqual([])
    })

    it('stays consistent when Orca stops between the profile move and the saved switch state', async () => {
      const { service, state, run } = await harness('opencode', openCodeProfiles)
      const save = state.settings
      let crash = true
      const crashing = async <T>(_cut: AutomaticAccountSwitchCut, go: () => Promise<T>) => {
        const result = await go()
        if (crash) {
          crash = false
          state.settings = save
          throw new Error('stopped')
        }
        return result
      }

      await expect(run(onProfile(A), crashing)).rejects.toThrow('stopped')
      expect(service.list('opencode').activeAccountId).toBe(C)

      // The next pass sees the chat limited on a profile the selection left and records it.
      expect(await run(onProfile(A))).toMatchObject({
        reasons: [{ reason: 'stays-on-profile', profiles: { from: 'Work', to: 'Personal' } }]
      })
      expect(state.settings.accountCooldowns?.opencode).toEqual({ [A]: RESET })
      expect(service.list('opencode').activeAccountId).toBe(C)
    })

    it('decides OpenCode and OpenCode 2 limits on one pool together', async () => {
      const { service, run, limited } = await harness('opencode', [
        { id: A, label: 'Work', integrations: ['anthropic'] },
        { id: B, label: 'Also limited', integrations: ['anthropic'] },
        { id: C, label: 'Personal', integrations: ['anthropic'] }
      ])
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: switchBatches reads only the adapter's provider.
      const pool = { provider: 'opencode' } as AutomaticSwitchAdapter
      const batches = switchBatches(
        new Map([
          ['opencode', pool],
          ['opencode2', pool]
        ]),
        new Map([
          ['opencode', [limited(onProfile(A))]],
          ['opencode2', [limited(onProfile(B), 'anthropic/model', 'chat-2')]]
        ])
      )
      expect(batches).toHaveLength(1)

      await run(batches[0].cuts)
      await run(batches[0].cuts)

      expect(service.list('opencode').activeAccountId).toBe(C)
    })

    it('uses evidence saved before a restart on the first pass', async () => {
      const { service, state, run } = await harness('opencode', openCodeProfiles)
      state.evidence = new ProfileSignInEvidenceStore(root)

      await run(onProfile(A))

      expect(service.list('opencode').activeAccountId).toBe(C)
    })

    it('finds the profile from the launch home alone, Devin on Windows by APPDATA', () => {
      expect(profileOfHome('opencode', onProfile(A), root)).toBe(A)
      expect(
        profileOfHome(
          'devin',
          { variable: 'XDG_DATA_HOME', path: join(root, 'devin', B, 'data') },
          root
        )
      ).toBe(B)
      expect(
        profileOfHome('devin', { variable: 'XDG_DATA_HOME', path: join(root, 'elsewhere') }, root)
      ).toBeUndefined()
      const env = { XDG_DATA_HOME: '/inherited/share', APPDATA: '/profile/data' }
      expect(launchDataHome('devin', env, 'win32')).toBe('/profile/data')
      expect(launchDataHome('devin', env, 'linux')).toBe('/inherited/share')
    })

    it('charges a Devin limit to the profile whose data folder the chat launched in', async () => {
      const { service, state, run } = await harness('devin', [
        { id: A, label: 'Devin work', integrations: ['devin'] },
        { id: B, label: 'Devin personal', integrations: ['devin'] }
      ])

      await run({ variable: 'APPDATA', path: join(root, 'devin', A, 'data') })

      expect(service.list('devin').activeAccountId).toBe(B)
      expect(state.settings.accountCooldowns?.devin).toEqual({ [A]: RESET })
    })
  }
)
