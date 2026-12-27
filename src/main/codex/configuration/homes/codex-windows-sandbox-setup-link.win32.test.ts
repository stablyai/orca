import { afterEach, expect, it, vi } from 'vitest'
import type * as NodeOs from 'node:os'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeTreeSync } from '#shared/file-write/windows-transient-lock-removal'
import { ACCESS_DENIED_ACE_TYPE } from '#shared/secure-storage/windows-secure-dacl'
import { loadWindowsSecurity } from '#shared/secure-storage/windows-security-addon'

const { homedirMock } = vi.hoisted(() => ({ homedirMock: vi.fn<() => string>() }))
vi.mock('node:os', async () => ({
  ...(await vi.importActual<typeof NodeOs>('node:os')),
  homedir: homedirMock
}))

const { shareCodexSandboxSetup } = await import('./codex-windows-sandbox-setup-link')

const root = mkdtempSync(join(tmpdir(), 'orca-codex-sandbox-setup-'))
afterEach(() => removeTreeSync(root))

// Passwords an account home shares must not become readable for everyone who can read ~/.codex.
it.runIf(process.platform === 'win32')(
  'links account homes to one setup whose passwords only the user can read',
  async () => {
    const security = loadWindowsSecurity()
    if ('error' in security) {
      throw new Error(security.error)
    }
    homedirMock.mockReturnValue(root)
    const systemHome = join(root, '.codex')
    mkdirSync(systemHome)
    const everyone = 'S-1-1-0'
    await security.addon.grantAccessAsync(systemHome, everyone, 0x1200a9, {
      inheritable: true,
      replace: true
    })
    const homes = ['first', 'second'].map((name) => join(root, name))
    for (const home of homes) {
      mkdirSync(join(home, '.sandbox-secrets'), { recursive: true })
      writeFileSync(join(home, 'config.toml'), '[windows]\nsandbox = "elevated"\n')
      writeFileSync(join(home, '.sandbox-secrets', 'sandbox_users.json'), 'stale')
    }

    await Promise.all(homes.map(shareCodexSandboxSetup))
    writeFileSync(join(homes[0], '.sandbox-secrets', 'sandbox_users.json'), 'current')

    const passwords = join(homes[1], '.sandbox-secrets', 'sandbox_users.json')
    expect(readFileSync(passwords, 'utf8')).toBe('current')
    expect(realpathSync(join(homes[1], '.sandbox'))).toBe(
      realpathSync(join(systemHome, '.sandbox'))
    )
    const rules = security.addon.getDaclAces(realpathSync(passwords))?.aces ?? []
    expect(rules.map((ace) => ace.sid)).toContain(security.userSid)
    // A PC that already ran Codex's setup has the group, and gets a deny rule instead.
    const denied = rules.some((ace) => ace.type === ACCESS_DENIED_ACE_TYPE)
    expect(denied || !rules.some((ace) => ace.sid === everyone)).toBe(true)
    expect(readdirSync(homes[0]).filter((name) => name.startsWith('.orca-old'))).toEqual([])
    expect(existsSync(join(homes[0], 'config.toml'))).toBe(true)
  }
)
