import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeSecureFile } from '../../shared/secure-storage/secure-file'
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

function profiles(): ManagedDataAccountService {
  const accounts = [
    { id: A, label: 'Work', integrations: ['anthropic'], createdAt: 1 },
    { id: B, label: 'Spare without Anthropic', integrations: ['openai'], createdAt: 2 },
    { id: C, label: 'Personal', integrations: ['anthropic'], createdAt: 3 }
  ]
  for (const { id } of accounts) {
    mkdirSync(join(root, 'opencode', id, 'data'), { recursive: true })
  }
  writeSecureFile(
    join(root, 'opencode', 'accounts.json'),
    JSON.stringify({ accounts, activeAccountId: A })
  )
  return new ManagedDataAccountService(root)
}

function limitedChat(profile: string): AutomaticAccountSwitchCut {
  return {
    id: 'chat-1',
    record: {
      options: { model: 'anthropic/model' }
    } as unknown as AutomaticAccountSwitchCut['record'],
    cut: { turnItemId: 'turn-1', resetsAt: RESET, turnEndedAt: NOW - 1_000, chain: 0, fence: 1 },
    home: { kind: 'opencode', locator: { kind: 'managed', managedProfileId: profile } }
  }
}

describe('automatic OpenCode profile switch', () => {
  it('moves new chats to the next usable profile once, and the limited chat stays', async () => {
    const service = profiles()
    let settings = { automaticAccountSwitching: true } as AccountSwitchSettings
    const adapter = createManagedDataSwitchAdapter('opencode', 'opencode', 'OpenCode', {
      settings: () => settings,
      saveState: (patch) => {
        settings = { ...settings, ...patch }
      },
      service: () => service,
      stateKey: () => '',
      now: () => NOW
    })
    const request = {
      provider: 'opencode',
      hostId: 'local',
      cuts: [limitedChat(A)],
      isCurrent: () => true,
      commitAtCut: <T>(_cut: AutomaticAccountSwitchCut, run: () => Promise<T>) => run()
    }

    const first = await adapter.switch(request)

    expect(service.list('opencode').activeAccountId).toBe(C)
    expect(settings.accountCooldowns?.opencode).toEqual({ [A]: RESET })
    expect(settings.automaticAccountSwitchHandledCuts?.opencode).toHaveLength(1)
    expect(first).toEqual({
      reasons: [
        {
          cut: request.cuts[0],
          reason: 'stays-on-profile',
          profiles: { from: 'Work', to: 'Personal' }
        }
      ]
    })

    const second = await adapter.switch(request)

    expect(second).toBeUndefined()
    expect(service.list('opencode').activeAccountId).toBe(C)
    expect(settings.accountCooldowns?.opencode).toEqual({ [A]: RESET })
  })

  it('leaves the selection alone when a person picked another profile first', async () => {
    const service = profiles()
    let settings = { automaticAccountSwitching: true } as AccountSwitchSettings
    const adapter = createManagedDataSwitchAdapter('opencode', 'opencode', 'OpenCode', {
      settings: () => settings,
      saveState: (patch) => {
        settings = { ...settings, ...patch }
      },
      service: () => service,
      stateKey: () => '',
      now: () => NOW
    })

    const result = await adapter.switch({
      provider: 'opencode',
      hostId: 'local',
      cuts: [limitedChat(A)],
      isCurrent: () => true,
      commitAtCut: async <T>(_cut: AutomaticAccountSwitchCut, run: () => Promise<T>) => {
        await service.select('opencode', B)
        return run()
      }
    })

    expect(result).toBeUndefined()
    expect(service.list('opencode').activeAccountId).toBe(B)
    expect(settings.accountCooldowns?.opencode ?? {}).toEqual({})
  })
})

describe('automatic Devin profile switch', () => {
  it('charges a limit to the profile whose data folder the chat launched in', async () => {
    const accounts = [A, B].map((id, i) => ({
      id,
      label: `Devin ${i}`,
      integrations: ['devin'],
      createdAt: i
    }))
    for (const { id } of accounts) {
      mkdirSync(join(root, 'devin', id, 'data'), { recursive: true })
    }
    writeSecureFile(
      join(root, 'devin', 'accounts.json'),
      JSON.stringify({ accounts, activeAccountId: A })
    )
    const service = new ManagedDataAccountService(root)
    let settings = { automaticAccountSwitching: true } as AccountSwitchSettings
    const adapter = createManagedDataSwitchAdapter('devin', 'devin', 'Devin', {
      settings: () => settings,
      saveState: (patch) => {
        settings = { ...settings, ...patch }
      },
      service: () => service,
      stateKey: () => '',
      now: () => NOW
    })

    await adapter.switch({
      provider: 'devin',
      hostId: 'local',
      cuts: [
        { ...limitedChat(A), home: { variable: 'APPDATA', path: join(root, 'devin', A, 'data') } }
      ],
      isCurrent: () => true,
      commitAtCut: <T>(_cut: AutomaticAccountSwitchCut, run: () => Promise<T>) => run()
    })

    expect(service.list('devin').activeAccountId).toBe(B)
    expect(settings.accountCooldowns?.devin).toEqual({ [A]: RESET })
  })
})
