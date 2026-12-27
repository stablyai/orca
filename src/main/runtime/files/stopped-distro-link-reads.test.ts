import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as GateModule from '../../wsl/discovery/wsl-background-distro-gate'
import type * as DriveMount from '../../wsl/filesystem/wsl-unc-drive-fs-path'

const seen = vi.hoisted((): { followed: string[] } => ({ followed: [] }))
vi.mock('../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof GateModule>()),
  readWslDistroRunningState: async () => 'stopped'
}))
vi.mock('../../wsl/filesystem/wsl-unc-drive-fs-path', async (importOriginal) => {
  const actual = await importOriginal<typeof DriveMount>()
  return {
    ...actual,
    realpathAcrossWslDriveMount: (path: string) => {
      seen.followed.push(path)
      return actual.realpathAcrossWslDriveMount(path)
    }
  }
})

import {
  PATH_ACCESS_DENIED_MESSAGE,
  resolveAuthorizedPath
} from '../../filesystem/access/filesystem-auth'
import { createLocalFilesystemProvider } from '../../providers/filesystem/local-provider'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { RuntimeTerminalArtifacts } from '../terminal/artifacts/terminal-artifacts'
import { readLocalRuntimeFilePrefix } from './file-reads'
import { guardRuntimeRead } from './file-target'

const platform = process.platform
const share = '\\\\wsl.localhost\\LinkedDistro\\home\\me\\docs'
let project = ''

beforeEach(() => {
  project = join(realpathSync(mkdtempSync(join(tmpdir(), 'orca-linked-distro-'))), 'project')
  mkdirSync(join(project, 'plain'), { recursive: true })
  // The link's text is what matters; nothing may open it.
  symlinkSync(share, join(project, 'link'))
  Object.defineProperty(process, 'platform', { value: 'win32' })
  seen.followed = []
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  rmSync(join(project, '..'), { recursive: true, force: true })
})

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: path checks read only the catalog.
const store = {
  getSettings: () => ({}),
  getRepos: () => [
    { id: 'repo', path: project, displayName: 'repo', badgeColor: '#000', addedAt: 0 }
  ],
  getProjects: () => [],
  getProjectGroups: () => [],
  getFolderWorkspaces: () => [],
  getAllWorktreeMeta: () => ({})
} as unknown as RuntimeStore

function readDir(path: string, roots: string[]) {
  const provider = createLocalFilesystemProvider({
    requireStore: () => store,
    resolveAuthorizedPath: (target, from) =>
      resolveAuthorizedPath(target, from, { exactRoots: roots })
  })
  return guardRuntimeRead(path, () => provider.readDir(path, { followSymlinks: true }))
}

const followedLink = () => seen.followed.some((path) => path.startsWith(join(project, 'link')))

it("never follows a project's link into a stopped distro, and still lists the link", async () => {
  await expect(readDir(join(project, 'link', 'sub'), [share])).rejects.toThrow(
    "WSL distro 'LinkedDistro' is not running. Open a terminal in it to start it."
  )
  expect(await readDir(project, [share])).toEqual(
    expect.arrayContaining([
      { name: 'link', isDirectory: false, isSymlink: true },
      { name: 'plain', isDirectory: true, isSymlink: false }
    ])
  )
  expect(followedLink()).toBe(false)
})

it('refuses a link out of the allowed folders as access denied, without following it', async () => {
  await expect(readDir(join(project, 'link'), [])).rejects.toThrow(PATH_ACCESS_DENIED_MESSAGE)
  expect(followedLink()).toBe(false)
})

it('lets the read a save does first start the distro, as the write would', async () => {
  const file = join(project, 'link', 'notes.md')
  await expect(readLocalRuntimeFilePrefix(file, store, 10)).rejects.toThrow()
  expect(followedLink()).toBe(false)
  await expect(readLocalRuntimeFilePrefix(file, store, 10, { forSave: true })).rejects.toThrow()
  expect(followedLink()).toBe(true)
})

it('holds back a permission for a view, not one a save or an older client asks for', async () => {
  const artifacts = new RuntimeTerminalArtifacts({
    resolveRuntimeFileTarget: () => Promise.reject(new Error('unused'))
  })
  const ask = (forSave?: boolean) =>
    artifacts.resolveAbsoluteFileGrant({
      worktreeId: 'w',
      absolutePath: join(project, 'link', 'notes.md'),
      forSave
    })
  await expect(ask(false)).rejects.toThrow('is not running')
  await expect(ask(true)).rejects.toThrow('ENOENT')
  await expect(ask()).rejects.toThrow('ENOENT')
})
