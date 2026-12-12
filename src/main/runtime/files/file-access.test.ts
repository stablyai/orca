import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { partialRuntimeStore } from '../construction/test-context/runtime-store-partial-fixture'
import { invalidateAuthorizedRootsCache } from '../../ipc/worktrees/removal/registered-worktree-roots-cache'
import { NOT_A_REGULAR_FILE_MESSAGE } from '../../filesystem/local-file-io/local-regular-file-read'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { RuntimeFileAccess } from './file-access'
import type { ResolvedRuntimeFileWorktree } from './file-target'

let base: string

afterEach(async () => {
  await rm(base, { recursive: true, force: true })
})

type OpenedTab = { filePath: string; relativePath: string }

/** A local worktree holding `root`, with the opened tab's paths recorded. */
async function openInWorktree<T = OpenedTab>(
  root: string,
  open: (access: RuntimeFileAccess, opened: OpenedTab[]) => Promise<T>
): Promise<T> {
  invalidateAuthorizedRootsCache()
  installFakeAppEnvironment({ getPath: (name) => join(base, name) })
  const store = partialRuntimeStore({
    getSettings: () => ({ floatingTerminalCwd: root, floatingTerminalTrustedCwds: [root] })
  })
  const opened: OpenedTab[] = []
  const access = new RuntimeFileAccess({
    requireStore: () => store,
    resolveRuntimeFileTarget: async () => ({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: opening uses only the worktree id and path.
      worktree: { id: 'wt', path: root } as ResolvedRuntimeFileWorktree,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    }),
    openFile: (_worktreeId, filePath, relativePath) => {
      opened.push({ filePath, relativePath })
    },
    openDiff: vi.fn()
  })
  return open(access, opened)
}

it('opens a worktree link that resolves outside as a user-named absolute path', async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'orca-runtime-open-link-')))
  const root = join(base, 'project')
  const outside = join(base, 'dotfiles')
  await mkdir(join(outside, 'my-skill'), { recursive: true })
  await mkdir(root)
  await writeFile(join(outside, 'my-skill', 'SKILL.md'), 'hi')
  // A dotfiles setup links .claude/skills out of the checkout; a junction needs no elevation on Windows.
  await symlink(outside, join(root, 'skills'), process.platform === 'win32' ? 'junction' : 'dir')

  const opened = await openInWorktree(root, async (access, tabs) => {
    await access.openMobileFile('id:wt', 'skills/my-skill/SKILL.md')
    return tabs
  })

  const filePath = join(root, 'skills', 'my-skill', 'SKILL.md')
  expect(opened).toEqual([{ filePath, relativePath: filePath }])
})

it('keeps a contained file’s relative path', async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'orca-runtime-open-plain-')))
  const root = join(base, 'project')
  await mkdir(root)
  await writeFile(join(root, 'notes.md'), 'hi')

  const opened = await openInWorktree(root, async (access, tabs) => {
    await access.openMobileFile('id:wt', 'notes.md')
    return tabs
  })

  expect(opened).toEqual([{ filePath: join(root, 'notes.md'), relativePath: 'notes.md' }])
})

it('refuses a link that resolves outside onto a directory', async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'orca-runtime-open-dir-')))
  const root = join(base, 'project')
  const outside = join(base, 'dotfiles')
  await mkdir(outside, { recursive: true })
  await mkdir(root)
  await symlink(outside, join(root, 'skills'), process.platform === 'win32' ? 'junction' : 'dir')

  await expect(
    openInWorktree(root, (access) => access.openMobileFile('id:wt', 'skills'))
  ).rejects.toThrow(NOT_A_REGULAR_FILE_MESSAGE)
})
