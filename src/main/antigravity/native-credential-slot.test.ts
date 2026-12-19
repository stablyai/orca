import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  antigravityUnifiedLoginEnabled,
  isAgyLoginArtifactFileName,
  isAgyLoginTempFileName,
  resolveActiveAntigravitySlot,
  resolveLinuxFileBackedAntigravitySlot
} from './native-credential-slot'

let home: string
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'agy-slot-'))
})
afterEach(async () => {
  await rm(home, { recursive: true, force: true })
})

describe('AGY_UNIFIED_LOGIN', () => {
  it('stays on by default and turns off only for values agy reads as off', () => {
    for (const value of [undefined, '', '1', 'true', 'TRUE', 'on', ' On ']) {
      expect(antigravityUnifiedLoginEnabled({ AGY_UNIFIED_LOGIN: value }, 'linux')).toBe(true)
    }
    for (const value of ['0', 'false', 'off', 'no', 'yes']) {
      expect(antigravityUnifiedLoginEnabled({ AGY_UNIFIED_LOGIN: value }, 'linux')).toBe(false)
    }
  })

  it('reads the variable case-insensitively only on Windows', () => {
    expect(antigravityUnifiedLoginEnabled({ agy_unified_login: '0' }, 'win32')).toBe(false)
    expect(
      antigravityUnifiedLoginEnabled({ agy_unified_login: '', AGY_UNIFIED_LOGIN: '0' }, 'win32')
    ).toBe(false)
    expect(antigravityUnifiedLoginEnabled({ agy_unified_login: '0' }, 'linux')).toBe(true)
  })
})

describe('resolveActiveAntigravitySlot', () => {
  const appDataDir = () => join(home, '.gemini', 'antigravity-cli')
  const desktopFlag = () => join(home, '.gemini', 'antigravity-unified-session')
  const fileFlag = () => join(appDataDir(), 'antigravity-oauth-token-unified-session')
  const resolve = (keyringBypassed: boolean, env: NodeJS.ProcessEnv = {}) =>
    resolveActiveAntigravitySlot({ userHome: home, keyringBypassed, env, platform: 'linux' })

  it('reads the desktop flag on keyring hosts and the app-data flag on file hosts', async () => {
    await mkdir(appDataDir(), { recursive: true })
    await writeFile(desktopFlag(), '')
    expect(await resolve(false)).toBe('unified')
    expect(await resolve(true)).toBe('legacy')

    await rm(desktopFlag())
    await writeFile(fileFlag(), '')
    expect(await resolve(false)).toBe('legacy')
    expect(await resolve(true)).toBe('unified')
  })

  it('ignores the flag when unified login is turned off', async () => {
    await mkdir(appDataDir(), { recursive: true })
    await writeFile(fileFlag(), '')
    expect(await resolve(true, { AGY_UNIFIED_LOGIN: 'false' })).toBe('legacy')
  })

  it('treats a missing path as legacy', async () => {
    await mkdir(join(home, '.gemini'), { recursive: true })
    await writeFile(appDataDir(), 'not a folder')
    expect(await resolve(true)).toBe('legacy')
  })

  it.skipIf(process.platform === 'win32')(
    'treats any other stat failure as unreadable',
    async () => {
      await mkdir(appDataDir(), { recursive: true })
      await symlink(fileFlag(), fileFlag())
      expect(await resolve(true)).toBe('unreadable')
    }
  )

  it('resolveLinuxFileBackedAntigravitySlot checks both app-data and desktop unified flags read-only', async () => {
    await mkdir(appDataDir(), { recursive: true })
    expect(await resolveLinuxFileBackedAntigravitySlot({ userHome: home, platform: 'linux' })).toBe(
      'legacy'
    )
    await writeFile(fileFlag(), '')
    expect(await resolveLinuxFileBackedAntigravitySlot({ userHome: home, platform: 'linux' })).toBe(
      'unified'
    )
    expect(
      await resolveLinuxFileBackedAntigravitySlot({
        userHome: home,
        env: { AGY_UNIFIED_LOGIN: '0' },
        platform: 'linux'
      })
    ).toBe('legacy')
    await rm(fileFlag())
    await writeFile(desktopFlag(), '')
    expect(await resolveLinuxFileBackedAntigravitySlot({ userHome: home, platform: 'linux' })).toBe(
      'unified'
    )
  })
})

it('keeps sweepable temp names apart from the login files themselves', () => {
  const logins = [
    'antigravity-oauth-token',
    'antigravity-oauth-token-unified',
    'antigravity-oauth-token-unified-session'
  ]
  const temps = [
    'antigravity-oauth-token.123-abc.tmp',
    'antigravity-oauth-token-unified.123-abc.tmp',
    'antigravity-oauth-token-unified-session.123-abc.tmp'
  ]
  const unrelated = [
    'antigravity-oauth-token.orca-empty',
    'antigravity-oauth-token.mutation',
    'antigravity-oauth-token-other',
    'antigravity-oauth-token-unified.tmp',
    'mcp_oauth_tokens.json'
  ]
  expect([...logins, ...temps, ...unrelated].filter(isAgyLoginTempFileName)).toEqual(temps)
  expect([...logins, ...temps, ...unrelated].filter(isAgyLoginArtifactFileName)).toEqual([
    ...logins,
    ...temps
  ])
})
