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
  it('reads HOME, USERPROFILE, and GEMINI_HOME case-insensitively on win32 with exact uppercase precedence and preserves POSIX whitespace', () => {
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

    // Exact uppercase wins when mixed-case aliases coexist on Windows.
    expect(
      acpCredentialStoreKey(
        {
          command: 'agy',
          args: [],
          env: { UserProfile: 'C:\\Users\\Stale', USERPROFILE: 'C:\\Users\\Exact' }
        },
        undefined,
        'win32'
      )
    ).toBe('c:\\users\\exact')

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

    // POSIX remains case-sensitive and preserves trailing/internal path whitespace.
    expect(
      acpCredentialStoreKey(
        { command: 'agy', args: [], env: { gemini_home: '/tmp/lower', HOME: '/home/alice' } },
        undefined,
        'linux'
      )
    ).toBe('/home/alice')
    expect(
      acpCredentialStoreKey(
        { command: 'agy', args: [], env: { HOME: '/home/my user/space ' } },
        undefined,
        'linux'
      )
    ).toBe('/home/my user/space ')
  })

  it('produces identical spec.key and cwd for mixed-case HOME, USERPROFILE, and GEMINI_HOME on win32', async () => {
    const fakeHome = await mkdtemp(join(tmpdir(), 'acp-win-home-'))
    dirs.push(fakeHome)
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')

    const upper = await acpSharedServerSpec({
      launch: {
        command: 'agy',
        args: ['acp'],
        cwd: '/fallback',
        env: { USERPROFILE: fakeHome, GEMINI_HOME: 'C:\\Profiles\\A' }
      }
    })
    const mixed = await acpSharedServerSpec({
      launch: {
        command: 'agy',
        args: ['acp'],
        cwd: '/fallback',
        env: { UserProfile: fakeHome, gemini_home: 'C:\\Profiles\\A' }
      }
    })
    expect(mixed.launch.cwd).toBe(fakeHome)
    expect(upper.launch.cwd).toBe(fakeHome)
    expect(mixed.key).toBe(upper.key)

    const upperHome = await acpSharedServerSpec({
      launch: { command: 'agy', args: ['acp'], cwd: '/fallback', env: { HOME: fakeHome } }
    })
    const lowerHome = await acpSharedServerSpec({
      launch: { command: 'agy', args: ['acp'], cwd: '/fallback', env: { home: fakeHome } }
    })
    expect(lowerHome.key).toBe(upperHome.key)
  })
})
