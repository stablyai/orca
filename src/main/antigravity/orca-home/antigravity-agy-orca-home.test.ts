import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

// The test homes have no selected OS account to restore.
vi.mock('../accounts/native-account-launch', () => ({
  restoreSelectedAntigravityAccount: async () => undefined
}))

// By default no key is saved in Orca's store.
const hasSavedKey = vi.hoisted(() => vi.fn(async () => false))
vi.mock('../chat/antigravity-chat-api-key-store', () => ({ hasAntigravityChatApiKey: hasSavedKey }))
const { antigravityAgyOrcaAccount } = await import('./antigravity-agy-orca-home')
const { AcpListingRefused } = await import('../../acp/discovery/acp-listing-account')

const folders: string[] = []
afterEach(() => {
  folders.splice(0).forEach((path) => rmSync(path, { recursive: true, force: true }))
})

function folder(): string {
  const path = mkdtempSync(join(tmpdir(), 'agy-orca-home-'))
  folders.push(path)
  return path
}

it.skipIf(process.platform === 'win32')(
  'replaces a destination symlink and never traverses a symlinked config directory outside Orca home',
  async () => {
    const home = folder()
    const user = folder()
    const outside = join(folder(), 'outside.json')
    writeFileSync(outside, '{"outside":true}')
    mkdirSync(join(user, '.gemini', 'config'), { recursive: true })
    const gateway = JSON.stringify({ gateway: { url: 'http://127.0.0.1:3425' } })
    const userConfig = join(user, '.gemini', 'config', 'config.json')
    writeFileSync(userConfig, gateway)
    mkdirSync(join(home, 'config'), { recursive: true })
    const dest = join(home, 'config', 'config.json')
    symlinkSync(outside, dest)

    await antigravityAgyOrcaAccount.prepare!(
      { GEMINI_HOME: home, HOME: user },
      { method: 'oauth-personal' }
    )
    expect(lstatSync(dest).isSymbolicLink()).toBe(false)
    expect(readFileSync(dest, 'utf8')).toBe(gateway)
    expect(readFileSync(outside, 'utf8')).toBe('{"outside":true}')

    // A symlinked <orca-home>/config -> ~/.gemini/config must be unlinked, never deleting ~/.gemini/config/config.json.
    rmSync(join(home, 'config'), { recursive: true, force: true })
    symlinkSync(join(user, '.gemini', 'config'), join(home, 'config'), 'junction')
    await antigravityAgyOrcaAccount.prepare!(
      { GEMINI_HOME: home, HOME: user, GEMINI_API_KEY: 'k' },
      { method: 'gemini-api-key' }
    )
    expect(existsSync(join(home, 'config'))).toBe(false)
    expect(readFileSync(userConfig, 'utf8')).toBe(gateway)

    // A symlinked <orca-home>/antigravity-acp/cache must not delete acp-auth-state.json outside Orca home.
    const outsideCache = folder()
    const outsideState = join(outsideCache, 'acp-auth-state.json')
    writeFileSync(outsideState, '{"methodId":"gemini-api-key"}')
    symlinkSync(outsideCache, join(home, 'antigravity-acp', 'cache'), 'junction')
    await antigravityAgyOrcaAccount.prepare!(
      { GEMINI_HOME: home, HOME: user },
      { method: 'oauth-personal' }
    )
    expect(existsSync(outsideState)).toBe(true)
  }
)

it('fails closed when ~/.gemini/antigravity-cli/settings.json is malformed under oauth-personal', async () => {
  const home = folder()
  const user = folder()
  mkdirSync(join(user, '.gemini', 'antigravity-cli'), { recursive: true })
  writeFileSync(join(user, '.gemini', 'antigravity-cli', 'settings.json'), '{not-json')
  await expect(
    antigravityAgyOrcaAccount.prepare!(
      { GEMINI_HOME: home, HOME: user },
      { method: 'oauth-personal' }
    )
  ).rejects.toThrow('could not be read')
  await expect(
    antigravityAgyOrcaAccount.prepare!(
      { GEMINI_HOME: home, HOME: user },
      { method: 'oauth-personal' },
      undefined,
      'listing'
    )
  ).rejects.toBeInstanceOf(AcpListingRefused)
  expect(existsSync(join(home, 'antigravity-acp', 'settings.json'))).toBe(false)
})

it.skipIf(process.platform === 'win32')(
  'copies the System default file login into an Enterprise model listing',
  async () => {
    const selection = await import('../accounts/agy-account-selection')
    const { agyDiscoveryHomeArgs } = await import('../acp/agy-discovery-home')
    const home = folder()
    const user = folder()
    const listing = folder()
    const env = { GEMINI_HOME: home, HOME: user, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' }
    const source = join(user, '.gemini', 'antigravity-cli')
    const name = 'antigravity-oauth-token'
    mkdirSync(source, { recursive: true })
    writeFileSync(join(source, name), '{"account":"system"}', { mode: 0o600 })
    const enabled = vi.spyOn(selection, 'privateAntigravityAccountsEnabled').mockReturnValue(true)
    selection.AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
    try {
      await antigravityAgyOrcaAccount.prepare!(
        env,
        { method: 'oauth-business', gcpProject: 'example', gcpLocation: 'global' },
        undefined,
        'listing'
      )
      await agyDiscoveryHomeArgs(listing, home, { env, userHome: user })
      expect(readFileSync(join(listing, 'agy-home', 'antigravity-acp', name), 'utf8')).toBe(
        '{"account":"system"}'
      )
    } finally {
      enabled.mockRestore()
    }
  }
)
