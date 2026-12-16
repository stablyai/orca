// QA (branch picker, `wsl -t` 0.1 s after opening it): the picker's branch read passed the gate,
// then kept touching the project's share as WSL stopped the distro, and a 9P touch booted it again.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as DistroCatalog from '../../../wsl/discovery/distro-catalog'

const fake = vi.hoisted(() => {
  const touches: string[] = []
  return {
    listed: ['Picked', 'Running'],
    touches,
    onCommonDirRead: (): void => {}
  }
})

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  realpath: async (path: string) => {
    fake.touches.push(`realpath ${path}`)
    return path
  },
  stat: async (path: string) => {
    fake.touches.push(`stat ${path}`)
    return { isDirectory: () => true, dev: 1n, ino: 1n, birthtimeNs: 1n }
  }
}))
// Stats `.git`, then reads `commondir`: each is its own touch of the share.
vi.mock('../../../../shared/git/metadata/git-common-directory', () => ({
  resolveGitCommonDirectory: async (root: string, options?: { beforeTouch?: () => void }) => {
    options?.beforeTouch?.()
    fake.touches.push(`stat ${root}\\.git`)
    fake.onCommonDirRead()
    options?.beforeTouch?.()
    fake.touches.push(`commondir ${root}`)
    return `${root}\\.git`
  }
}))
vi.mock('../../source-control/resolve-git-dir', () => ({
  resolveGitDir: async (root: string) => {
    fake.touches.push(`gitDir ${root}`)
    return `${root}\\.git`
  }
}))
vi.mock('../../command-runner/host-routing/wsl-linked-worktree-git-routing', () => ({
  prepareWslLinkedWorktreeGitRouting: async () => false
}))
// Only wsl.exe is faked: the running-list cache, its anchors and the gate's notes are real.
vi.mock('../../../wsl/discovery/distro-catalog', async (importOriginal) => {
  const { resolveRunningWslDistros } =
    await import('../../../wsl/discovery/wsl-running-distro-cache')
  return {
    ...(await importOriginal<typeof DistroCatalog>()),
    listRunningWslDistrosAsync: (
      options: Parameters<typeof DistroCatalog.listRunningWslDistrosAsync>[0]
    ) => resolveRunningWslDistros(async () => [...fake.listed], options)
  }
})

import { noteWslDistroMayHaveStopped } from '../../../wsl/discovery/wsl-background-distro-gate'
import { resolveBranchSnapshotIdentity } from './branch-ref-snapshot-identity'

const platform = process.platform
// The gate's notes are module-wide: each test reads its own distro.
const repoIn = (distro: string): string => `\\\\wsl.localhost\\${distro}\\home\\me\\repo`

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  fake.touches.length = 0
  fake.onCommonDirRead = () => {}
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
})

it('stops touching the share once the distro may have stopped mid-read', async () => {
  // A watcher or pane in the distro dies to `wsl -t` while the read is under way.
  const REPO = repoIn('Picked')
  fake.onCommonDirRead = () => noteWslDistroMayHaveStopped('Picked')

  await expect(resolveBranchSnapshotIdentity(REPO, {})).rejects.toMatchObject({
    code: 'WSL_DISTRO_STOPPED'
  })
  // The stop lands between two touches inside the common-dir read: the second never runs.
  expect(fake.touches).toEqual([`realpath ${REPO}`, `stat ${REPO}\\.git`])
})

it('reads the whole identity while the distro keeps running', async () => {
  const REPO = repoIn('Running')
  const identity = await resolveBranchSnapshotIdentity(REPO, {})
  expect(identity?.gitDir).toBe(`${REPO}\\.git`)
  expect(fake.touches).toHaveLength(9)
})
