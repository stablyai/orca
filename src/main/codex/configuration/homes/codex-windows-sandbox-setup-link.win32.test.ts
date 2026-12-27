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
import {
  ACCESS_DENIED_ACE_TYPE,
  findPrivateDaclViolation
} from '#shared/secure-storage/windows-secure-dacl'
import { loadWindowsSecurity } from '#shared/secure-storage/windows-security-addon'

const { homedirMock } = vi.hoisted(() => ({ homedirMock: vi.fn<() => string>() }))
vi.mock('node:os', async () => ({
  ...(await vi.importActual<typeof NodeOs>('node:os')),
  homedir: homedirMock
}))

const { shareCodexSandboxSetup } = await import('./codex-windows-sandbox-setup-link')

const root = mkdtempSync(join(tmpdir(), 'orca-codex-sandbox-setup-'))
afterEach(() => removeTreeSync(root))

// Codex's own rule lands on the link, so without Orca's rule sandboxed commands read the passwords.
it.runIf(process.platform === 'win32')(
  'shares the first setup without letting sandboxed commands read its passwords',
  async () => {
    const security = loadWindowsSecurity()
    if ('error' in security) {
      throw new Error(security.error)
    }
    homedirMock.mockReturnValue(root)
    // Stands for Codex's sandbox group, which a PC without Codex does not have.
    const sandboxed = 'S-1-5-32-546'
    const homes = ['first', 'second'].map((name) => join(root, name))
    const password = (home: string): string => join(home, '.sandbox-secrets', 'sandbox_users.json')
    for (const home of homes) {
      mkdirSync(home)
      writeFileSync(join(home, 'config.toml'), '[windows]\nsandbox = "elevated"\n')
      writeFileSync(join(home, '.orca-managed-home'), 'account')
    }
    await Promise.all(homes.map((home) => shareCodexSandboxSetup(home)))
    expect(existsSync(join(root, '.codex'))).toBe(false)

    mkdirSync(join(homes[0], '.sandbox-secrets'))
    mkdirSync(join(homes[0], '.sandbox'))
    writeFileSync(join(homes[0], '.sandbox', 'setup_marker.json'), '{}')
    writeFileSync(password(homes[0]), 'first setup')
    security.addon.setDaclSddl(
      join(homes[0], '.sandbox-secrets'),
      `D:(D;OICI;0x1301bf;;;${sandboxed})`
    )
    for (const home of [homes[0], homes[1], homes[0]]) {
      await shareCodexSandboxSetup(home)
    }

    const shared = password(join(root, '.codex'))
    expect(homes.map((home) => realpathSync(password(home)))).toEqual([
      realpathSync(shared),
      realpathSync(shared)
    ])
    expect(readFileSync(shared, 'utf8')).toBe('first setup')
    // One deny rule after three launches; the marker is the user's alone, as Codex writes it.
    const rules = security.addon.getDaclAces(join(root, '.codex', '.sandbox-secrets'))?.aces ?? []
    const denied = rules.filter((ace) => ace.type === ACCESS_DENIED_ACE_TYPE)
    expect(denied.map((ace) => ace.sid)).toEqual([sandboxed])
    const marker = join(root, '.codex', '.sandbox', 'setup_marker.json')
    for (const file of [shared, marker]) {
      const dacl = security.addon.getDaclAces(file)
      expect(findPrivateDaclViolation(dacl, security.userSid)).toBeNull()
    }
    // An older Orca must refuse these homes, or its removal follows the links.
    expect(readdirSync(homes[0]).filter((name) => name.startsWith('.orca'))).toEqual([
      '.orca-managed-home-linked'
    ])
  }
)
