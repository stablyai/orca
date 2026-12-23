import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { findRuntimeWorkspaceFileOwner } from '../../../shared/file-access/runtime-workspace-file-owner'
import { invalidateAuthorizedRootsCache } from '../../ipc/worktrees/removal/registered-worktree-roots-cache'
import {
  partialRuntimeStore,
  storeFolderWorkspace
} from '../construction/test-context/runtime-store-partial-fixture'
import { RuntimeFileAccess } from './file-access'
import type { ResolvedRuntimeFileTarget } from './file-target'

let base: string
let outer: string
let nested: string
let other: string
const openFile = vi.fn()

function fileAccess(): RuntimeFileAccess {
  const roots: Record<string, string> = { outer, nested, other }
  const targetOf = (id: string): ResolvedRuntimeFileTarget => ({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: opens use only the worktree id and path.
    worktree: {
      id,
      path: roots[id]
    } as ResolvedRuntimeFileTarget['worktree'],
    executionHostId: LOCAL_EXECUTION_HOST_ID
  })
  const store = partialRuntimeStore({
    // Every folder is readable, so only the workspace check can refuse.
    getFolderWorkspaces: () => [
      storeFolderWorkspace({ id: 'base', projectGroupId: 'group', folderPath: base })
    ]
  })
  return new RuntimeFileAccess({
    requireStore: () => store,
    // As when an SSH copy of the worktree shares its id.
    resolveRuntimeFileTarget: async () => {
      throw new Error('selector_ambiguous')
    },
    resolveKnownWorkspaceFileTarget: async (absolutePath, executionHostId) => {
      const owner = findRuntimeWorkspaceFileOwner(
        Object.entries(roots).map(([workspaceId, rootPath]) => ({
          workspaceId,
          rootPath,
          executionHostId: LOCAL_EXECUTION_HOST_ID
        })),
        absolutePath,
        executionHostId
      )
      return owner && { ...targetOf(owner.workspaceId), relativePath: owner.relativePath }
    },
    openFile,
    openDiff: vi.fn()
  })
}

beforeEach(async () => {
  invalidateAuthorizedRootsCache()
  openFile.mockReset()
  base = await realpath(await mkdtemp(join(tmpdir(), 'orca-file-link-')))
  installFakeAppEnvironment({ getPath: (name) => join(base, name) })
  outer = join(base, 'outer')
  nested = join(outer, 'nested')
  other = join(base, 'other')
  await mkdir(nested, { recursive: true })
  await mkdir(other)
  await writeFile(join(nested, 'a.ts'), '')
  await writeFile(join(other, 'b.ts'), '')
  await writeFile(join(base, 'secret.txt'), '')
})

afterEach(async () => {
  await rm(base, { recursive: true, force: true })
})

it('opens and focuses the file in the nearest workspace', async () => {
  await fileAccess().openKnownWorkspaceFile(join(nested, 'a.ts'), { line: 7 })
  expect(openFile.mock.calls).toEqual([
    ['nested', join(nested, 'a.ts'), 'a.ts', null, 'all', { line: 7 }]
  ])
})

it('refuses paths that leave the workspace, folders and missing files', async () => {
  // A junction needs no privilege on Windows.
  await symlink(base, join(outer, 'up'), 'junction')
  await symlink(other, join(outer, 'sibling'), 'junction')
  const access = fileAccess()
  for (const path of [
    join(base, 'secret.txt'),
    `${outer}/../secret.txt`,
    `${outer}/../other/b.ts`,
    join(outer, 'up', 'secret.txt'),
    join(outer, 'sibling', 'b.ts')
  ]) {
    await expect(access.openKnownWorkspaceFile(path), path).rejects.toThrow(
      'file_outside_known_workspaces'
    )
  }
  await mkdir(join(outer, 'folder'))
  await expect(access.openKnownWorkspaceFile(join(outer, 'folder'))).rejects.toThrow(
    'Not a regular file'
  )
  await expect(access.openKnownWorkspaceFile(join(outer, 'gone.ts'))).rejects.toThrow('ENOENT')
  expect(openFile).not.toHaveBeenCalled()
})

it.skipIf(process.platform === 'win32')('refuses a FIFO', async () => {
  execFileSync('mkfifo', [join(outer, 'events.log')])
  await expect(fileAccess().openKnownWorkspaceFile(join(outer, 'events.log'))).rejects.toThrow(
    'Not a regular file'
  )
  expect(openFile).not.toHaveBeenCalled()
})
