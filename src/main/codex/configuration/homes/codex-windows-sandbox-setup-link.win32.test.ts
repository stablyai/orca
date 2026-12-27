import { afterAll, expect, it, vi } from 'vitest'
import type * as NodeOs from 'node:os'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeTreeSync } from '#shared/file-write/windows-transient-lock-removal'

const { homedirMock } = vi.hoisted(() => ({ homedirMock: vi.fn<() => string>() }))
vi.mock('node:os', async () => ({
  ...(await vi.importActual<typeof NodeOs>('node:os')),
  homedir: homedirMock
}))

const { shareCodexSandboxSetup, whenCodexSandboxSetupPassEnds } =
  await import('./codex-windows-sandbox-setup-link')

const root = mkdtempSync(join(tmpdir(), 'orca-codex-sandbox-setup-'))
const run = (program: string, ...args: string[]): string =>
  execFileSync(join(process.env.SystemRoot ?? '', 'System32', program), args, { encoding: 'utf8' })
const group = (action: '/add' | '/delete'): string =>
  run('net.exe', 'localgroup', 'CodexSandboxUsers', action)
let ownsGroup = false
afterAll(() => {
  if (ownsGroup) {
    group('/delete')
  }
  removeTreeSync(root)
})

// Codex never renews its rule through a link, so a wrong link lets sandboxed commands read passwords.
// Needs an administrator and Codex's real group name, so never on a developer's PC.
it.runIf(process.platform === 'win32' && process.env.GITHUB_ACTIONS)(
  "links homes only while Codex's deny rule on the shared passwords names today's group",
  async () => {
    homedirMock.mockReturnValue(root)
    group('/add')
    ownsGroup = true
    const system = join(root, '.codex')
    const homes = ['first', 'second'].map((name) => join(root, name))
    const secrets = (home: string): string => join(home, '.sandbox-secrets')
    const passwords = (home: string): string =>
      readFileSync(join(secrets(home), 'sandbox_users.json'), 'utf8')
    const setUp = (home: string): void => {
      mkdirSync(secrets(home), { recursive: true })
      mkdirSync(join(home, '.sandbox'), { recursive: true })
      writeFileSync(join(home, '.sandbox', 'setup_marker.json'), '{}')
      writeFileSync(join(secrets(home), 'sandbox_users.json'), home)
    }
    const deny = (home: string): string =>
      run('icacls.exe', secrets(home), '/deny', 'CodexSandboxUsers:(OI)(CI)M')
    const launch = async (home: string): Promise<void> => {
      await shareCodexSandboxSetup(home, () => homes)
      await whenCodexSandboxSetupPassEnds()
    }
    const linked = (): boolean[] =>
      homes.map((home) => !!lstatSync(secrets(home), { throwIfNoEntry: false })?.isSymbolicLink())
    for (const home of homes) {
      mkdirSync(home)
      writeFileSync(join(home, '.orca-managed-home'), 'account')
    }

    setUp(homes[0])
    await launch(homes[1])
    expect([existsSync(system), ...linked()]).toEqual([false, false, false])

    deny(homes[0])
    await launch(homes[1])
    expect(linked()).toEqual([true, true])
    expect([system, ...homes].map(passwords)).toEqual([homes[0], homes[0], homes[0]])
    // An older Orca must refuse these homes, or its removal follows the links.
    expect(readdirSync(homes[0]).filter((name) => name.startsWith('.orca'))).toEqual([
      '.orca-managed-home-linked'
    ])

    group('/delete')
    group('/add')
    await launch(homes[0])
    expect(linked()).toEqual([false, false])
    expect(passwords(system)).toBe(homes[0])

    deny(system)
    await launch(homes[0])
    expect(linked()).toEqual([true, true])

    renameSync(system, `${system}-old`)
    await launch(homes[0])
    expect(linked()).toEqual([false, false])
  }
)
