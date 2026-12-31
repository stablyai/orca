import { win32 } from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { withCatalogReads } from '../../runtime/construction/test-context/catalog-reads-fixture'
import type * as NodeFsPromises from 'node:fs/promises'
import type * as NodePath from 'node:path'
import type * as DistroGate from '../discovery/wsl-background-distro-gate'

// Background sweeps over `L:\…`, a drive mapped to a stopped distro: any read of it boots the distro.
const { stat, lstat, realpath, readlink } = vi.hoisted(() => {
  const inodes = new Map<string, bigint>()
  const missing = (path: string): boolean => /(\.git|gone)$/u.test(path)
  return {
    // Each folder its own identity, so listed and parent folders are told apart.
    stat: vi.fn(async (path: string) => {
      if (missing(path)) {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      }
      if (!inodes.has(path)) {
        inodes.set(path, BigInt(inodes.size + 1))
      }
      return { isDirectory: () => true, dev: 1n, ino: inodes.get(path) }
    }),
    lstat: vi.fn(async (path: string) => {
      if (missing(path)) {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      }
      return { isDirectory: () => true, isSymbolicLink: () => path === 'C:\\links\\proj' }
    }),
    realpath: vi.fn(async (path: string) => path),
    readlink: vi.fn(async () => 'L:\\src\\app')
  }
})

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof NodeFsPromises>()),
  stat,
  lstat,
  realpath,
  readlink
}))
// Windows path rules, so a drive-letter path counts as absolute on any test host.
vi.mock('node:path', async (importOriginal) => ({
  ...(await importOriginal<typeof NodePath>()),
  isAbsolute: (path: string) => win32.isAbsolute(path)
}))
vi.mock('../discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: async () => 'stopped'
}))
vi.mock('@orca/process-host', () => ({
  runProcess: async () => ({
    code: 0,
    timedOut: false,
    stdout: 'L||\\\\wsl.localhost\\orca-qa-own'
  })
}))
vi.mock('@orca/process-host/windows-system-binary', () => ({ windowsPowerShellPath: () => 'ps' }))

const platform = process.platform
const onDrive = (calls: unknown[][]): unknown[] =>
  calls.filter(([path]) => typeof path === 'string' && path.startsWith('L:'))
const driveReads = (): unknown[] =>
  onDrive([...stat.mock.calls, ...lstat.mock.calls, ...realpath.mock.calls, ...readlink.mock.calls])

/** A project in the drive, and a local one whose old worktree base is in the drive. */
function sweptStore(options: { linkedFolder?: boolean } = {}) {
  return withCatalogReads({
    getRepos: () => [
      { id: 'repo-1', path: 'L:\\src\\app', displayName: 'app', kind: 'git' },
      {
        id: 'repo-2',
        path: 'C:\\src\\tool',
        displayName: 'tool',
        kind: 'git',
        worktreeBasePath: 'L:\\wt'
      }
    ],
    getFolderWorkspaces: () => [
      { folderPath: 'L:\\home\\qa\\repo' },
      ...(options.linkedFolder ? [{ folderPath: 'C:\\links\\proj' }] : [])
    ],
    getAllWorktreeMeta: () => ({ 'repo-1::L:\\src\\wt': {} }),
    getSettings: () => ({ workspaceDir: 'C:\\ws', nestWorkspaces: true })
  })
}

// Why: the sweep's first cold import alone can outlast a test's timeout.
beforeAll(async () => {
  await import('../../workspaces/cleanup/chat-history/deleted-workspace-folders')
}, 60_000)

beforeEach(async () => {
  vi.resetModules()
  for (const spy of [stat, lstat, realpath, readlink]) {
    spy.mockClear()
  }
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const lastKnown = await import('./wsl-mapped-drive-last-known')
  lastKnown.seedWslMappedDriveAnswers([
    { letter: 'L', share: '\\\\wsl.localhost\\orca-qa-own', at: 1, lookup: 'read' }
  ])
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
})

describe('the chat-history sweep, with projects in the drive', () => {
  it('scopes only local workspace parents and never reads the drive', async () => {
    const folders = await import('../../workspaces/cleanup/chat-history/deleted-workspace-folders')
    const store = sweptStore()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sweep reads only these.
    const listed = await folders.readListedFolders(store as never, undefined, 'L:\\bots')
    const parents = await folders.readWorkspaceParents(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sweep reads only these.
      store as never,
      listed,
      undefined,
      'L:\\bots'
    )
    // The local project's nested workspaces only: never the drive project's, wherever they nest.
    expect(parents.scopePaths.some((path) => path.includes('tool'))).toBe(true)
    expect(parents.scopePaths.filter((path) => path.includes('app'))).toEqual([])
    expect(parents.botsRootPaths).toEqual([])
    // Can't tell, never deleted: a chat in the drive is kept.
    expect(await folders.goneFolderOf('L:\\home\\qa\\repo\\gone')).toBeNull()
    expect(driveReads()).toEqual([])
  })

  it('does not follow a listed folder linked into the drive', async () => {
    const folders = await import('../../workspaces/cleanup/chat-history/deleted-workspace-folders')
    const store = sweptStore({ linkedFolder: true })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sweep reads only these.
    const listed = await folders.readListedFolders(store as never, undefined, null)
    // Where the link leads is unknown, so nothing is proven gone.
    expect(listed.complete).toBe(false)
    expect(driveReads()).toEqual([])
  })

  it('never takes a transcript stored in the drive for deletion', async () => {
    const { classifySession } =
      await import('../../workspaces/cleanup/chat-history/swept-transcript-eligibility')
    const transcript = (filePath: string) => ({
      agent: 'claude' as const,
      filePath,
      cwd: 'C:\\ws\\tool\\gone',
      modifiedAt: '2000-01-01T00:00:00.000Z',
      executionHostId: 'local' as const
    })
    const now = Date.parse('2001-01-01T00:00:00.000Z')
    // A CLAUDE_CONFIG_DIR or CODEX_HOME in the drive is never read by the sweep; one on C: is.
    expect(classifySession(transcript('L:\\claude\\projects\\p\\s.jsonl'), now)).toBe('outOfScope')
    expect(classifySession(transcript('C:\\claude\\projects\\p\\s.jsonl'), now)).toBe('sweepable')
  })
})

describe('the terminal-history GC, with projects in the drive', () => {
  it('does not probe its deleted worktree or repo', async () => {
    const { createStillGoneCheck } =
      await import('../../pty/history/terminal-history-session-folder-gc')
    const check = (localRepoPaths: Map<string, string>, liveWorktreeIds: Set<string>) =>
      createStillGoneCheck({
        localRepoPaths,
        liveSessionIds: new Set(),
        referencedSessionIds: () => new Set(),
        liveWorktreeIds,
        goneByWorktreeId: new Map(),
        candidates: []
      })
    const isStillGone = check(new Map([['repo-1', 'L:\\src\\app']]), new Set())
    expect(await isStillGone('repo-1::L:\\src\\wt')).toBe(false)
    // Its worktree elsewhere: the repo itself is still never probed.
    expect(await isStillGone('repo-1::C:\\wt\\gone')).toBe(false)
    // A repo elsewhere with a worktree (and a live sibling) in the drive: still never probed.
    const besideLocalRepo = check(
      new Map([['repo-2', 'C:\\src\\app']]),
      new Set(['repo-2::L:\\src\\live'])
    )
    expect(await besideLocalRepo('repo-2::L:\\src\\wt')).toBe(false)
    expect(onDrive([...stat.mock.calls, ...lstat.mock.calls])).toEqual([])
  })
})
