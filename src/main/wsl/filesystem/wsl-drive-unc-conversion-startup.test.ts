import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorktreeLinkIo } from './wsl-drive-unc-worktree-links'
import type { WslDriveUncWorktreeLink } from '../../../shared/wsl-move/wsl-drive-unc-conversion-types'

// The link files sit on C:, which this computer may lack: an in-memory drive stands in.
const drive = vi.hoisted(() => {
  const state: {
    files: Map<string, string>
    rootThere: boolean
    dMounted: boolean
    reads: string[]
    atCommit: string[]
  } = { files: new Map(), rootThere: true, dMounted: true, reads: [], atCommit: [] }
  return state
})
const RECORD = 'C:\\src\\app\\.git\\worktrees\\wt\\gitdir'
const WORKTREE = 'C:\\src\\wt\\.git'

vi.mock('../../orca-profiles/project-transfer/profile-project-domain-state', () => ({
  readProfileProjectTransferState: () => ({ revision: 1, documents: [], state: {} }),
  writeProfileProjectDomainChanges: () => {
    // What the record holds at the commit: the conversion's commit point comes first.
    drive.atCommit.push(drive.files.get('C:\\src\\app\\.git\\worktrees\\wt\\gitdir') ?? '')
  }
}))
vi.mock('../../orca-profiles/project-transfer/profile-project-domain-changes', () => ({
  prepareProfileProjectDomainChanges: () => ({ replacements: [{}] })
}))
vi.mock('./wsl-drive-unc-state-rewrite', () => ({
  rewriteWslDriveUncState: (state: unknown) => ({ state, worktreeIds: new Map() })
}))

const { runWslDriveUncConversionsAtStartup } = await import('./wsl-drive-unc-conversion-startup')
const { listWslDriveUncConversions, writeWslDriveUncConversion } =
  await import('./wsl-drive-unc-conversion-journal')

const io: WorktreeLinkIo = {
  read: async (file) => {
    drive.reads.push(file)
    const text = drive.files.get(file)
    if (text === undefined) {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    }
    return text
  },
  write: async (file, text) => {
    drive.reads.push(file)
    drive.files.set(file, text)
  },
  driveRootExists: async (path) => (path.startsWith('D:') ? drive.dMounted : drive.rootThere)
}

const RECORD_FROM = '/mnt/c/src/wt/.git'
const RECORD_TO = 'C:/src/wt/.git'
const WORKTREE_FROM = '/mnt/c/src/app/.git/worktrees/wt'
const WORKTREE_TO = '../app/.git/worktrees/wt'
const DAY_MS = 24 * 60 * 60 * 1000

let dir = ''
const PAIR: WslDriveUncWorktreeLink = {
  record: { file: RECORD, from: RECORD_FROM, to: RECORD_TO },
  worktree: { file: WORKTREE, from: WORKTREE_FROM, to: WORKTREE_TO }
}
// A second worktree on D:, a drive that comes and goes.
const D_RECORD = 'C:\\src\\app\\.git\\worktrees\\dwt\\gitdir'
const D_PAIR: WslDriveUncWorktreeLink = {
  record: { file: D_RECORD, from: '/mnt/d/dwt/.git', to: 'D:/dwt/.git' },
  worktree: {
    file: 'D:\\dwt\\.git',
    from: '/mnt/c/src/app/.git/worktrees/dwt',
    to: 'C:/src/app/.git/worktrees/dwt'
  }
}

const run = (storeRuns: string[] = [], at = new Date(0)) =>
  runWslDriveUncConversionsAtStartup({
    userDataPath: dir,
    profileUserDataPath: dir,
    profileId: 'p1',
    stores: [{ id: 'history', run: () => void storeRuns.push('history') }],
    worktreeLinkIo: io,
    now: () => at
  })

const journal = () => listWslDriveUncConversions(dir)[0]
const linksDone = () => journal()?.rewrittenStores.includes('worktree-links')

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wsl-drive-unc-startup-'))
  drive.files = new Map([
    [RECORD, `${RECORD_FROM}\n`],
    [WORKTREE, `gitdir: ${WORKTREE_FROM}\n`]
  ])
  drive.rootThere = true
  drive.dMounted = true
  drive.reads = []
  drive.atCommit = []
  writeJournal([PAIR])
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function writeJournal(
  worktreeLinks: WslDriveUncWorktreeLink[],
  worktreeLinksPendingSince?: string
): void {
  writeWslDriveUncConversion(dir, {
    ...(worktreeLinksPendingSince ? { worktreeLinksPendingSince } : {}),
    version: 1,
    migrationId: 'conv-1',
    profileId: 'p1',
    distro: 'Ubuntu',
    repoIds: ['r1'],
    folderWorkspaceIds: [],
    rootPaths: [],
    phase: 'prepared',
    worktreeIds: [],
    worktreeLinks,
    rewrittenStores: [],
    createdAt: '1970-01-01T00:00:00.000Z',
    updatedAt: '1970-01-01T00:00:00.000Z'
  })
}

describe("a drive-path conversion's worktree links at startup", () => {
  it('rewrites both links of a pair, only after the profile commit', async () => {
    await run()
    expect(drive.atCommit).toEqual([`${RECORD_FROM}\n`])
    expect(drive.files.get(RECORD)).toBe(`${RECORD_TO}\n`)
    expect(drive.files.get(WORKTREE)).toBe(`gitdir: ${WORKTREE_TO}\n`)
    expect(linksDone()).toBe(true)
  })

  it('waits for a drive that is not there yet, without holding back the stores', async () => {
    drive.files.delete(WORKTREE)
    drive.rootThere = false
    const storeRuns: string[] = []
    await run(storeRuns)
    expect(drive.files.get(RECORD)).toBe(`${RECORD_FROM}\n`)
    expect(storeRuns).toEqual(['history'])
    expect(linksDone()).toBe(false)

    drive.files.set(WORKTREE, `gitdir: ${WORKTREE_FROM}\n`)
    drive.rootThere = true
    await run(storeRuns)
    expect(drive.files.get(RECORD)).toBe(`${RECORD_TO}\n`)
    expect(drive.files.get(WORKTREE)).toBe(`gitdir: ${WORKTREE_TO}\n`)
    expect(linksDone()).toBe(true)
  })

  it('gives up on a drive still missing a week later', async () => {
    drive.files.delete(WORKTREE)
    drive.rootThere = false
    await run([], new Date(0))
    await run([], new Date(8 * DAY_MS))
    expect(linksDone()).toBe(true)
    drive.files.set(WORKTREE, `gitdir: ${WORKTREE_FROM}\n`)
    await run([], new Date(9 * DAY_MS))
    expect(drive.files.get(RECORD)).toBe(`${RECORD_FROM}\n`)
  })

  it('leaves a pair alone for good once the user deleted a side on a drive that is there', async () => {
    drive.files.delete(WORKTREE)
    await run()
    expect(linksDone()).toBe(true)
    // Later, `git worktree repair` in WSL brings the old link back: Orca never rewrites it now.
    drive.files.set(WORKTREE, `gitdir: ${WORKTREE_FROM}\n`)
    await run()
    expect(drive.files.get(RECORD)).toBe(`${RECORD_FROM}\n`)
    expect(drive.files.get(WORKTREE)).toBe(`gitdir: ${WORKTREE_FROM}\n`)
  })

  it('leaves a pair alone for good once the user changed a side', async () => {
    drive.files.set(WORKTREE, 'gitdir: /mnt/c/elsewhere/.git/worktrees/wt\n')
    await run()
    expect(drive.files.get(RECORD)).toBe(`${RECORD_FROM}\n`)
    expect(linksDone()).toBe(true)
    drive.files.set(WORKTREE, `gitdir: ${WORKTREE_FROM}\n`)
    await run()
    expect(drive.files.get(RECORD)).toBe(`${RECORD_FROM}\n`)
  })

  it('never reads a settled pair again while another still waits for its drive', async () => {
    writeJournal([PAIR, D_PAIR])
    drive.files.set(D_RECORD, '/mnt/d/dwt/.git\n')
    drive.dMounted = false
    // The user moved worktree A elsewhere: A settles, B waits for D:.
    drive.files.set(WORKTREE, 'gitdir: /mnt/c/elsewhere/.git/worktrees/wt\n')
    await run()
    expect(linksDone()).toBe(false)
    // A WSL `git worktree repair` brings A's old link back; Orca must not touch A now.
    drive.files.set(WORKTREE, `gitdir: ${WORKTREE_FROM}\n`)
    await run()
    expect(drive.files.get(RECORD)).toBe(`${RECORD_FROM}\n`)
    expect(drive.files.get(WORKTREE)).toBe(`gitdir: ${WORKTREE_FROM}\n`)
  })

  it('treats an unreadable pending start time as long past', async () => {
    writeJournal([D_PAIR], 'not a date')
    drive.dMounted = false
    await run()
    expect(linksDone()).toBe(true)
  })

  it('never reads or writes a planned link that is not on a drive letter', async () => {
    writeJournal([
      {
        record: { file: '\\\\wsl.localhost\\Ubuntu\\gitdir', from: RECORD_FROM, to: RECORD_TO },
        worktree: null
      }
    ])
    await run()
    expect(drive.reads).toEqual([])
    expect(linksDone()).toBe(true)
  })
})
