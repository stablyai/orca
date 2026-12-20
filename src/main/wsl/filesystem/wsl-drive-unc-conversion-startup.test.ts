import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const commits = vi.hoisted(() => {
  const state: { seen: string[]; linkFile: string } = { seen: [], linkFile: '' }
  return state
})
vi.mock('../../orca-profiles/project-transfer/profile-project-domain-state', () => ({
  readProfileProjectTransferState: () => ({ revision: 1, documents: [], state: {} }),
  writeProfileProjectDomainChanges: () => {
    // What the link holds at the commit: the conversion's commit point comes first.
    commits.seen.push(readFileSync(commits.linkFile, 'utf8'))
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

let dir = ''
let recordFile = ''
let worktreeFile = ''
const RECORD_FROM = '/mnt/c/src/wt/.git'
const RECORD_TO = 'C:/src/wt/.git'
const WORKTREE_FROM = '/mnt/c/src/app/.git/worktrees/wt'
const WORKTREE_TO = '../app/.git/worktrees/wt'

function journal(): void {
  writeWslDriveUncConversion(dir, {
    version: 1,
    migrationId: 'conv-1',
    profileId: 'p1',
    distro: 'Ubuntu',
    repoIds: ['r1'],
    folderWorkspaceIds: [],
    rootPaths: [],
    phase: 'prepared',
    worktreeIds: [],
    worktreeLinks: [
      {
        record: { file: recordFile, from: RECORD_FROM, to: RECORD_TO },
        worktree: { file: worktreeFile, from: WORKTREE_FROM, to: WORKTREE_TO }
      }
    ],
    rewrittenStores: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  })
}

const run = (storeRuns: string[]) =>
  runWslDriveUncConversionsAtStartup({
    userDataPath: dir,
    profileUserDataPath: dir,
    profileId: 'p1',
    stores: [{ id: 'history', run: () => void storeRuns.push('history') }]
  })

const stepsDone = () => listWslDriveUncConversions(dir)[0]?.rewrittenStores

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wsl-drive-unc-startup-'))
  recordFile = join(dir, 'gitdir')
  worktreeFile = join(dir, 'dot-git')
  commits.seen = []
  commits.linkFile = recordFile
  writeFileSync(recordFile, `${RECORD_FROM}\n`)
  writeFileSync(worktreeFile, `gitdir: ${WORKTREE_FROM}\n`)
  journal()
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe("a D1c conversion's worktree links at startup", () => {
  it('rewrites both links of a pair, only after the profile commit', async () => {
    await run([])
    expect(commits.seen).toEqual([`${RECORD_FROM}\n`])
    expect(readFileSync(recordFile, 'utf8')).toBe(`${RECORD_TO}\n`)
    expect(readFileSync(worktreeFile, 'utf8')).toBe(`gitdir: ${WORKTREE_TO}\n`)
    expect(stepsDone()).toContain('worktree-links')
  })

  it('rewrites neither side while one is missing, keeps the step pending and runs the stores', async () => {
    rmSync(worktreeFile)
    const storeRuns: string[] = []
    await run(storeRuns)
    expect(readFileSync(recordFile, 'utf8')).toBe(`${RECORD_FROM}\n`)
    expect(storeRuns).toEqual(['history'])
    expect(stepsDone()).toEqual(['history'])

    // The drive is back at the next startup.
    writeFileSync(worktreeFile, `gitdir: ${WORKTREE_FROM}\n`)
    await run(storeRuns)
    expect(readFileSync(recordFile, 'utf8')).toBe(`${RECORD_TO}\n`)
    expect(readFileSync(worktreeFile, 'utf8')).toBe(`gitdir: ${WORKTREE_TO}\n`)
    expect(stepsDone()).toEqual(['history', 'worktree-links'])
  })

  it('rewrites neither side when one changed since the check', async () => {
    writeFileSync(worktreeFile, 'gitdir: /mnt/c/elsewhere/.git/worktrees/wt\n')
    await run([])
    expect(readFileSync(recordFile, 'utf8')).toBe(`${RECORD_FROM}\n`)
    expect(stepsDone()).not.toContain('worktree-links')
  })
})
