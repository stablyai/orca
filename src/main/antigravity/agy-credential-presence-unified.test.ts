import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

const published = vi.hoisted(() => vi.fn(async () => false))
vi.mock('./agy-stranded-login', () => ({ publishStrandedAgyLoginFromSlots: published }))
vi.mock('./native-macos-credentials', () => ({
  readAntigravityMacOSCredentialPresence: async () => 'absent'
}))
vi.mock('../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => '/orca-data'
}))

const { agyCredentialPresence } = await import('./agy-credential-presence')

const homes: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  published.mockClear()
  homes.splice(0).forEach((home) => rmSync(home, { recursive: true, force: true }))
})

/** A home holding only a unified token file agy left behind, with its session flag if `flag`. */
function homeWithUnifiedFile(flag = false): string {
  const home = mkdtempSync(join(tmpdir(), 'agy-presence-unified-'))
  homes.push(home)
  const dir = join(home, '.gemini', 'antigravity-cli')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'antigravity-oauth-token-unified'), 'stale-unified', { mode: 0o600 })
  if (flag) {
    writeFileSync(join(dir, 'antigravity-oauth-token-unified-session'), '')
  }
  return home
}

it.skipIf(process.platform === 'win32')(
  "never takes a stale unified file for a login on a macOS keychain host, so a chat's stranded login stays recoverable",
  async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    const home = homeWithUnifiedFile()
    expect(await agyCredentialPresence(home, { env: {} })).toBe('absent')
    expect(published).not.toHaveBeenCalledWith(expect.anything(), home, 'present')
    expect(published).toHaveBeenCalledWith('/orca-data', home, 'absent')
  }
)

it.skipIf(process.platform === 'win32')(
  'counts a unified file with its flag as a login on a file-store host',
  async () => {
    const env = { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' }
    expect(await agyCredentialPresence(homeWithUnifiedFile(true), { env })).toBe('present')
    // Without its flag agy can't sign in from it.
    expect(await agyCredentialPresence(homeWithUnifiedFile(), { env })).toBe('absent')
  }
)
