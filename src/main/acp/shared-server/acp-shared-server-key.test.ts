import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { acpCredentialStoreKey, acpSharedServerSpec } from './acp-shared-server-key'

const dirs: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

describe('acp-shared-server-key Windows env casing', () => {
  it('reads HOME, USERPROFILE, and GEMINI_HOME case-insensitively on win32', () => {
    const a = acpCredentialStoreKey(
      { command: 'agy', args: [], env: { USERPROFILE: 'C:\\Users\\Alice\\' } },
      undefined,
      'win32'
    )
    const b = acpCredentialStoreKey(
      { command: 'agy', args: [], env: { UserProfile: 'C:\\Users\\Alice' } },
      undefined,
      'win32'
    )
    const c = acpCredentialStoreKey(
      { command: 'agy', args: [], env: { home: 'C:\\Users\\Alice' } },
      undefined,
      'win32'
    )
    expect(a).toBe('c:\\users\\alice')
    expect(b).toBe(a)
    expect(c).toBe(a)

    const g1 = acpCredentialStoreKey(
      { command: 'agy', args: [], env: { GEMINI_HOME: 'C:\\Profiles\\Acct1\\' } },
      undefined,
      'win32'
    )
    const g2 = acpCredentialStoreKey(
      { command: 'agy', args: [], env: { gemini_home: 'C:\\Profiles\\Acct1' } },
      undefined,
      'win32'
    )
    expect(g1).toBe('c:\\profiles\\acct1')
    expect(g2).toBe(g1)

    // POSIX remains case-sensitive.
    expect(
      acpCredentialStoreKey(
        { command: 'agy', args: [], env: { gemini_home: '/tmp/lower', HOME: '/home/alice' } },
        undefined,
        'linux'
      )
    ).toBe('/home/alice')
  })

  it('resolves sharedServerCwd from mixed-case UserProfile on win32', async () => {
    const fakeHome = await mkdtemp(join(tmpdir(), 'acp-win-home-'))
    dirs.push(fakeHome)
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const spec = await acpSharedServerSpec({
      launch: { command: 'agy', args: ['acp'], cwd: '/fallback', env: { UserProfile: fakeHome } }
    })
    expect(spec.launch.cwd).toBe(fakeHome)
  })
})
