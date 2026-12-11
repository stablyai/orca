import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ManagedDataAccountService } from './service'
import { captureDataAccountCredentials } from './credential-capture'
import { mistralVibeAccountEnvironment } from './mistral-vibe-key'
import {
  MANAGED_DATA_ACCOUNT_PROVIDERS,
  type ManagedDataAccountProvider
} from '../../shared/agent-accounts/managed-account-types'

let root: string
let storage: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-mistral-vibe-account-'))
  storage = join(root, 'managed')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

function sourceVibeHome(): string {
  const home = join(root, 'source-vibe-home')
  mkdirSync(home, { recursive: true })
  writeFileSync(
    join(home, 'auth_mechanism.json'),
    JSON.stringify({ version: 1, mechanism: 'api_key', source: 'explicit' })
  )
  writeFileSync(join(home, '.env'), 'MISTRAL_API_KEY=test-key\n')
  return home
}

describe('mistral-vibe managed data account', () => {
  it('is a registered data-account provider', () => {
    expect(MANAGED_DATA_ACCOUNT_PROVIDERS).toContain('mistral-vibe')
  })

  it('captures the Vibe auth marker and .env into a private account home', async () => {
    const destination = join(root, 'account', 'data')
    const integrations = await captureDataAccountCredentials(
      'mistral-vibe',
      sourceVibeHome(),
      destination
    )
    expect(integrations).toEqual(['mistral-vibe'])
    const mechanism = JSON.parse(readFileSync(join(destination, 'auth_mechanism.json'), 'utf8'))
    expect(mechanism).toEqual({ version: 1, mechanism: 'api_key', source: 'explicit' })
    expect(readFileSync(join(destination, '.env'), 'utf8')).toContain('MISTRAL_API_KEY=test-key')
  })

  it('persists an account-specific key from the environment when .env has none', async () => {
    const home = join(root, 'keyring-only-home')
    mkdirSync(home, { recursive: true })
    writeFileSync(
      join(home, 'auth_mechanism.json'),
      JSON.stringify({ version: 1, mechanism: 'api_key', source: 'explicit' })
    )
    const previous = process.env.MISTRAL_API_KEY
    process.env.MISTRAL_API_KEY = 'env-key-123'
    try {
      const destination = join(root, 'account', 'data')
      await captureDataAccountCredentials('mistral-vibe', home, destination)
      expect(readFileSync(join(destination, '.env'), 'utf8')).toContain('MISTRAL_API_KEY=env-key-123')
    } finally {
      if (previous === undefined) {
        delete process.env.MISTRAL_API_KEY
      } else {
        process.env.MISTRAL_API_KEY = previous
      }
    }
  })

  it('rejects a Vibe home without a valid auth marker', async () => {
    const home = join(root, 'empty-vibe-home')
    mkdirSync(home, { recursive: true })
    await expect(
      captureDataAccountCredentials('mistral-vibe', home, join(root, 'account', 'data'))
    ).rejects.toThrow()
  })

  it('persists accounts on disk so they survive app updates, and launches with VIBE_HOME', async () => {
    const service = new ManagedDataAccountService(storage)
    const state = await service.add('mistral-vibe', sourceVibeHome(), 'work')
    expect(state.accounts).toHaveLength(1)
    expect(state.activeAccountId).toBe(state.accounts[0].id)
    // File-backed, not settings-backed: the registry lives outside the versioned profile state.
    expect(existsSync(join(storage, 'mistral-vibe', 'accounts.json'))).toBe(true)
    // A fresh service over the same root (as after an app update) still lists the account.
    const reloaded = new ManagedDataAccountService(storage)
    expect(reloaded.list('mistral-vibe').accounts).toHaveLength(1)
    const env = reloaded.launchEnvironment('mistral-vibe')
    expect(env.VIBE_HOME).toBe(
      join(storage, 'mistral-vibe', state.accounts[0].id.toLowerCase(), 'data')
    )
    expect(env.XDG_DATA_HOME).toBeUndefined()
    // The account's key is pinned so an inherited MISTRAL_API_KEY cannot override it.
    expect(env.MISTRAL_API_KEY).toBe('test-key')
  })

  it('pins an empty key when the account home has none, neutralizing an inherited MISTRAL_API_KEY', () => {
    const accountDir = join(root, 'vibe-account')
    mkdirSync(join(accountDir, 'data'), { recursive: true })
    writeFileSync(
      join(accountDir, 'data', 'auth_mechanism.json'),
      JSON.stringify({ version: 1, mechanism: 'oauth', source: 'browser' })
    )
    const env = mistralVibeAccountEnvironment(accountDir)
    expect(env.MISTRAL_API_KEY).toBe('')
    expect(env.VIBE_HOME).toBe(join(accountDir, 'data'))
  })

  it('keeps opencode and devin behavior unchanged', async () => {
    const service = new ManagedDataAccountService(storage)
    const provider: ManagedDataAccountProvider = 'devin'
    const state = service.list(provider)
    expect(state).toEqual({ accounts: [], activeAccountId: null })
  })
})
