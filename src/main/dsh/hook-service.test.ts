import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import type * as Os from 'node:os'
import { homedir, tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { localDiskSftp } from '../agent-hooks/installation/remote/local-disk-sftp.test-fixture'
import { dshHookService } from './hook-service'

vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof Os>()),
  homedir: vi.fn()
}))
// This machine's own DSH must not decide the outcome.
vi.mock('../../shared/shell/command-resolution/system-cli-install-dirs', () => ({
  getBaseVersionManagerDirectories: () => [],
  getSystemCliInstallDirectories: () => []
}))
vi.mock('./dsh-install-directories', () => ({ dshInstallDirectories: () => [] }))

const USER_ROWS = "- id: llm-deepseek\n  config:\n    apiKeyEnv: 'MY_KEY'\n"
const HOOK_PACKAGES = ['@deepseek-ai/dsh-hooks-claude-code', '@deepseek-ai/dsh-hook-protocol']

let home: string
let patchPath: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'orca-dsh-service-'))
  patchPath = join(home, '.dsh', 'cordis.patch.yml')
  vi.mocked(homedir).mockReturnValue(home)
  vi.stubEnv('DSH_HOME', '')
  vi.stubEnv('PATH', '')
  writeAt(patchPath, USER_ROWS)
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

function writeAt(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

function addPackages(directory: string, packages: readonly string[] = HOOK_PACKAGES): void {
  for (const name of packages) {
    writeAt(join(directory, 'node_modules', name, 'package.json'), `{"name":"${name}"}`)
  }
}

const readPatch = (): string => readFileSync(patchPath, 'utf8')

/** Puts a `dsh` command on PATH whose package carries `packages` the way npm nests them. */
function installDsh(name: string, packages: readonly string[]): void {
  const packageDir = join(home, name, 'node_modules', '@deepseek-ai', 'dsh')
  writeAt(join(packageDir, 'package.json'), '{"name":"@deepseek-ai/dsh"}')
  const entry = join(packageDir, 'lib', 'bin.js')
  writeAt(entry, '')
  chmodSync(entry, 0o755)
  addPackages(packageDir, packages)
  const bin = join(home, name, 'bin')
  mkdirSync(bin)
  if (process.platform === 'win32') {
    const script = '"%~dp0..\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js"'
    writeFileSync(join(bin, 'dsh.cmd'), `@${script} %*`)
  } else {
    symlinkSync(entry, join(bin, 'dsh'))
  }
  vi.stubEnv('PATH', [process.env.PATH, bin].filter(Boolean).join(delimiter))
}

it('keeps an unloadable row out of the DSH patch', async () => {
  installDsh('current', [])
  // Before DSH creates a profile nothing is proven, so the row is written.
  expect((await dshHookService.install()).state).toBe('installed')
  expect(readPatch()).toContain('orca-agent-hooks')

  const profiles = join(home, '.dsh', 'profiles')
  writeAt(join(profiles, 'acp', 'package.json'), '{}')
  writeAt(join(profiles, 'dsh-tui', 'package.json'), '{}')
  expect((await dshHookService.getStatus()).detail).not.toContain('restart Orca')
  const withheld = await dshHookService.install()
  expect(withheld).toMatchObject({ state: 'partial', managedHooksPresent: true })
  expect(withheld.detail).toContain('pnpm add @deepseek-ai/dsh-hooks-claude-code@')
  expect(withheld.detail).toContain('restart Orca')
  expect(readPatch()).toBe(USER_ROWS)

  // An unreadable profile may be a working one.
  const unreadable = join(profiles, 'dsh-tui', 'package.json')
  writeFileSync(unreadable, '{')
  await dshHookService.install()
  expect(readPatch()).toContain('orca-agent-hooks')
  writeFileSync(unreadable, '{}')
  await dshHookService.install()
  expect(readPatch()).toBe(USER_ROWS)

  addPackages(join(profiles, 'acp'))
  expect((await dshHookService.install()).state).toBe('partial')
  expect(readPatch()).toContain('orca-agent-hooks')
})

it('keeps the row unless every DSH installation is proven to lack the packages', async () => {
  writeAt(join(home, '.dsh', 'profiles', 'acp', 'package.json'), '{"dependencies":{}}')
  await dshHookService.install()
  expect(readPatch()).toContain('orca-agent-hooks')

  installDsh('current', [])
  await dshHookService.install()
  expect(readPatch()).toBe(USER_ROWS)

  installDsh('older', HOOK_PACKAGES)
  expect(await dshHookService.getStatus()).toMatchObject({
    state: 'not_installed',
    managedHooksPresent: false
  })
  expect((await dshHookService.install()).detail).not.toContain('restart Orca')
  expect(readPatch()).toContain('orca-agent-hooks')
})

it('counts packages all DSH profiles share', async () => {
  installDsh('current', [])
  const profiles = join(home, '.dsh', 'profiles')
  writeAt(join(profiles, 'acp', 'package.json'), '{}')
  addPackages(profiles)
  expect((await dshHookService.install()).state).toBe('installed')
  expect(readPatch()).toContain('orca-agent-hooks')
})

it('keeps the row on a remote host, whose DSH installation is unknown', async () => {
  const profile = join(home, '.dsh', 'profiles', 'acp')
  writeAt(join(profile, 'package.json'), '{}')
  const partial = await dshHookService.installRemote(localDiskSftp(), home)
  expect(partial).toMatchObject({ state: 'partial', managedHooksPresent: true })
  expect(partial.detail).not.toContain('restart Orca')
  expect(readPatch()).toContain('orca-agent-hooks')

  addPackages(profile)
  expect((await dshHookService.installRemote(localDiskSftp(), home)).state).toBe('installed')
})

it('reports withheld hooks as present until they are removed, and stops for a mid-install disable', async () => {
  installDsh('current', [])
  writeAt(join(home, '.dsh', 'profiles', 'acp', 'package.json'), '{}')
  await dshHookService.install()
  expect(await dshHookService.getStatus()).toMatchObject({
    state: 'partial',
    managedHooksPresent: true
  })
  expect(await dshHookService.remove()).toMatchObject({
    state: 'not_installed',
    managedHooksPresent: false
  })

  addPackages(join(home, '.dsh', 'profiles', 'acp'))
  await dshHookService.install({ shouldContinue: () => false })
  expect(readPatch()).toBe(USER_ROWS)
})
