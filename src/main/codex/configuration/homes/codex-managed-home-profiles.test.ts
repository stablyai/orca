import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as NodeOs from 'node:os'
import type * as NodeFsPromises from 'node:fs/promises'
import {
  type PathLike,
  chmodSync,
  closeSync,
  linkSync,
  openSync,
  writeSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { homedirMock, beforeLink, beforeRename, afterRename } = vi.hoisted(() => ({
  homedirMock: vi.fn<() => string>(),
  beforeLink: vi.fn<(path: PathLike) => void>(),
  beforeRename: vi.fn<(path: PathLike) => void>(),
  afterRename: vi.fn<(path: PathLike) => void>()
}))

vi.mock('node:fs/promises', async () => {
  const actual = await vi.importActual<typeof NodeFsPromises>('node:fs/promises')
  return {
    ...actual,
    async link(...args: Parameters<typeof actual.link>) {
      beforeLink(args[0])
      await actual.link(...args)
    },
    async rename(...args: Parameters<typeof actual.rename>) {
      beforeRename(args[0])
      await actual.rename(...args)
      afterRename(args[0])
    }
  }
})

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('node:os')
  return { ...actual, homedir: homedirMock }
})

const { syncCodexGlobalInstructionsIntoManagedHome } = await import('./codex-home-paths')

const { publishProfileCopy, isMirroredProfile } =
  await import('./codex-managed-home-resource-copy-marker')
const {
  assertCodexProfileFile,
  copiedCodexProfileSource,
  listCodexProfileNames,
  syncManagedCodexProfiles
} = await import('./codex-managed-home-profiles')

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-codex-profile-sync-'))
  homedirMock.mockReturnValue(join(root, 'user'))
  mkdirSync(join(root, 'user', '.codex'), { recursive: true })
  mkdirSync(join(root, 'managed'), { recursive: true })
})
afterEach(() => {
  beforeLink.mockReset()
  beforeRename.mockReset()
  afterRename.mockReset()
  rmSync(root, { recursive: true, force: true })
})

// A managed home without the user's profile runs `codex --profile` on the default provider.
it.skipIf(process.platform === 'win32')(
  'links a profile from ~/.codex, removes the link with its source, and keeps a profile the user made',
  async () => {
    const source = join(root, 'user', '.codex', 'local.config.toml')
    const linked = join(root, 'managed', 'local.config.toml')
    const own = join(root, 'managed', 'mine.config.toml')
    writeFileSync(source, 'model = "m"\n')
    mkdirSync(join(root, 'user', '.codex', 'folder.config.toml'))
    writeFileSync(own, 'model = "own"\n')
    await syncManagedCodexProfiles(join(root, 'managed'))
    expect(
      lstatSync(join(root, 'managed', 'folder.config.toml'), { throwIfNoEntry: false })
    ).toBeUndefined()
    expect(lstatSync(linked).isSymbolicLink()).toBe(true)
    expect(readFileSync(linked, 'utf8')).toBe('model = "m"\n')

    rmSync(source)
    await syncManagedCodexProfiles(join(root, 'managed'))
    expect(lstatSync(linked, { throwIfNoEntry: false })).toBeUndefined()
    expect(readFileSync(own, 'utf8')).toBe('model = "own"\n')
  }
)

it('rolls back a fresh copy if the ownership marker cannot be created', () => {
  const systemHomePath = join(root, 'user', '.codex')
  const managedHomePath = join(root, 'managed')
  writeFileSync(join(systemHomePath, 'AGENTS.md'), 'instructions')
  writeFileSync(join(managedHomePath, '.orca-resource-copies'), 'occupied')
  syncCodexGlobalInstructionsIntoManagedHome({ systemHomePath, managedHomePath })
  expect(lstatSync(join(managedHomePath, 'AGENTS.md'), { throwIfNoEntry: false })).toBeUndefined()
})

it.skipIf(process.platform === 'win32')(
  'publishes a symlinked profile with its ownership and leaves a replacement alone',
  async () => {
    const name = 'work.config.toml'
    const source = join(root, 'user', '.codex', name)
    const target = join(root, 'managed', name)
    const real = join(root, 'real')
    writeFileSync(real, 'model = "local"')
    symlinkSync(real, source)
    await publishProfileCopy(source, target)
    expect(await copiedCodexProfileSource(target)).toBe(source)
    expect(await isMirroredProfile(target)).toBe(true)
    writeFileSync(real, 'model = "new"')
    await expect(copiedCodexProfileSource(target)).rejects.toThrow(/stale/)
    const managed = join(root, 'managed')
    await Promise.all([syncManagedCodexProfiles(managed), syncManagedCodexProfiles(managed)])
    expect(readFileSync(target, 'utf8')).toBe('model = "local"')
    await expect(copiedCodexProfileSource(target)).rejects.toThrow(/Move .*work.config.toml/)
    renameSync(target, join(root, 'saved'))
    await syncManagedCodexProfiles(managed)
    expect(readFileSync(target, 'utf8')).toBe('model = "new"')
    rmSync(target)
    await publishProfileCopy(source, target)
    rmSync(target)
    writeFileSync(target, 'mine')
    rmSync(source)
    await syncManagedCodexProfiles(join(root, 'managed'))
    expect(readFileSync(target, 'utf8')).toBe('mine')
  }
)

it('keeps an open fallback copy writable when the system profile disappears', async () => {
  const home = join(root, 'managed')
  const target = join(home, 'work.config.toml')
  const source = join(root, 'user', '.codex', 'work.config.toml')
  writeFileSync(source, 'old')
  await publishProfileCopy(source, target)
  const fd = openSync(target, 'a')
  try {
    rmSync(source)
    await syncManagedCodexProfiles(home)
    await expect(copiedCodexProfileSource(target)).rejects.toThrow(/stale/)
    writeSync(fd, ' edit')
  } finally {
    closeSync(fd)
  }
  expect(readFileSync(target, 'utf8')).toBe('old edit')
})

it.skipIf(process.platform === 'win32')(
  'preserves a user replacement installed as a stale link is retired',
  async () => {
    const home = join(root, 'managed')
    const name = 'work.config.toml'
    const target = join(home, name)
    const source = join(root, 'user', '.codex', name)
    symlinkSync(source, target)

    beforeRename.mockImplementationOnce((path) => {
      if (path === target) {
        const replacement = join(root, 'replacement')
        writeFileSync(replacement, 'user replacement')
        renameSync(replacement, target)
      }
    })
    afterRename.mockImplementationOnce((path) => {
      if (path === target) {
        writeFileSync(target, 'newer user replacement', { flag: 'wx' })
      }
    })

    await syncManagedCodexProfiles(home)
    expect(readFileSync(target, 'utf8')).toBe('newer user replacement')
    const markers = join(home, '.orca-resource-copies')
    const backup = readdirSync(markers).find((entry) => entry.startsWith('profile-retired-'))
    expect(backup).toBeDefined()
    expect(readFileSync(join(markers, backup!, `${name}.preserved`), 'utf8')).toBe(
      'user replacement'
    )

    rmSync(target)
    await syncManagedCodexProfiles(home)
    expect(lstatSync(target, { throwIfNoEntry: false })).toBeUndefined()
  }
)

it('ignores a copy marker left after the target and source are deleted', async () => {
  const name = 'work.config.toml'
  const source = join(root, 'user', '.codex', name)
  const target = join(root, 'managed', name)
  writeFileSync(source, 'old')
  await publishProfileCopy(source, target)
  rmSync(target)
  rmSync(source)

  await expect(copiedCodexProfileSource(target)).resolves.toBeNull()
})

it.each(['legacy copy', 'edited copy'])('treats a %s as owned by the account', async (kind) => {
  const home = join(root, 'managed')
  const name = 'work.config.toml'
  const target = join(home, name)
  const source = join(root, 'user', '.codex', name)
  writeFileSync(source, 'old')
  await publishProfileCopy(source, target)
  rmSync(source)

  if (kind === 'legacy copy') {
    rmSync(join(home, '.orca-resource-copies', `${name}.copy.sha256`))
  } else {
    writeFileSync(target, 'edited')
  }

  await syncManagedCodexProfiles(home)
  expect(await listCodexProfileNames(home)).toEqual(['work'])
  expect(readFileSync(target, 'utf8')).toBe(kind === 'legacy copy' ? 'old' : 'edited')
  await expect(copiedCodexProfileSource(target)).resolves.toBeNull()
})

it('retries an interrupted restore without inheriting the system profile', async () => {
  const home = join(root, 'managed')
  const name = 'work.config.toml'
  const target = join(home, name)
  writeFileSync(join(root, 'user', '.codex', name), 'system profile')
  const markers = join(home, '.orca-resource-copies')
  mkdirSync(markers)
  const directory = mkdtempSync(join(markers, 'profile-retired-'))
  const pending = join(directory, name)
  writeFileSync(pending, 'account profile')

  beforeLink.mockImplementationOnce(() => {
    throw Object.assign(new Error('interrupted restore'), { code: 'EIO' })
  })
  await syncManagedCodexProfiles(home)
  expect(lstatSync(target, { throwIfNoEntry: false })).toBeUndefined()
  expect(readFileSync(pending, 'utf8')).toBe('account profile')

  await syncManagedCodexProfiles(home)
  expect(readFileSync(target, 'utf8')).toBe('account profile')
  expect(readdirSync(markers)).toEqual([])
})

it('clears the retirement entry after an interrupted restore already published the file', async () => {
  const home = join(root, 'managed')
  const name = 'work.config.toml'
  const target = join(home, name)
  const markers = join(home, '.orca-resource-copies')
  mkdirSync(markers)
  const directory = mkdtempSync(join(markers, 'profile-retired-'))
  const pending = join(directory, name)
  writeFileSync(pending, 'account profile')
  linkSync(pending, target)

  await syncManagedCodexProfiles(home)
  expect(readFileSync(target, 'utf8')).toBe('account profile')
  expect(readdirSync(markers)).toEqual([])
})

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'refuses a regular profile that cannot be opened',
  async () => {
    const file = join(root, 'user', '.codex', 'work.config.toml')
    writeFileSync(file, 'model="account"')
    chmodSync(file, 0)
    await expect(assertCodexProfileFile('work', file)).rejects.toThrow(/EACCES/)
  }
)

it('lists the same profiles before and after account preparation without modifying the home', async () => {
  const system = join(root, 'user', '.codex')
  const home = join(root, 'managed')
  for (const name of ['shared', 'blocked', 'shadowed', 'retired', 'stale', 'unchanged']) {
    writeFileSync(join(system, `${name}.config.toml`), 'model="system"')
  }
  writeFileSync(join(home, 'own.config.toml'), 'model="own"')
  writeFileSync(join(home, 'shadowed.config.toml'), 'model="account"')
  mkdirSync(join(home, 'blocked.config.toml'))
  const retired = join(system, 'retired.config.toml')
  await publishProfileCopy(retired, join(home, 'retired.config.toml'))
  rmSync(retired)
  for (const name of ['stale.config.toml', 'unchanged.config.toml']) {
    await publishProfileCopy(join(system, name), join(home, name))
  }
  writeFileSync(join(system, 'stale.config.toml'), 'model="updated"')
  const expected = ['own', 'shadowed', 'shared', 'unchanged']
  expect(await listCodexProfileNames(home)).toEqual(expected)
  expect(lstatSync(join(home, 'shared.config.toml'), { throwIfNoEntry: false })).toBeUndefined()
  await syncManagedCodexProfiles(home)
  expect(await listCodexProfileNames(home)).toEqual(expected)
  expect(readFileSync(join(home, 'shadowed.config.toml'), 'utf8')).toBe('model="account"')
  expect(await listCodexProfileNames(system)).toEqual([
    'blocked',
    'shadowed',
    'shared',
    'stale',
    'unchanged'
  ])
})
