import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
const FROM = '/mnt/c/src/wt/.git'
const TO = 'C:/src/wt/.git'

function journal(linkFile: string): void {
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
    worktreeLinks: [{ kind: 'record', file: linkFile, from: FROM, to: TO }],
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

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wsl-drive-unc-startup-'))
  commits.seen = []
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe("a D1c conversion's worktree links at startup", () => {
  it('rewrites them only after the profile commit', async () => {
    commits.linkFile = join(dir, 'gitdir')
    writeFileSync(commits.linkFile, `${FROM}\n`)
    journal(commits.linkFile)
    await run([])
    expect(commits.seen).toEqual([`${FROM}\n`])
    expect(readFileSync(commits.linkFile, 'utf8')).toBe(`${TO}\n`)
    expect(listWslDriveUncConversions(dir)[0]?.rewrittenStores).toContain('worktree-links')
  })

  it('keeps a failed link for the next startup without holding back the stores', async () => {
    commits.linkFile = join(dir, 'probe')
    writeFileSync(commits.linkFile, '')
    const linkFile = join(dir, 'gitdir')
    // A folder where the link should be: reading it fails.
    mkdirSync(linkFile)
    journal(linkFile)
    const storeRuns: string[] = []
    await run(storeRuns)
    expect(storeRuns).toEqual(['history'])
    expect(listWslDriveUncConversions(dir)[0]?.rewrittenStores).toEqual(['history'])

    rmSync(linkFile, { recursive: true })
    writeFileSync(linkFile, `${FROM}\n`)
    await run(storeRuns)
    expect(readFileSync(linkFile, 'utf8')).toBe(`${TO}\n`)
    expect(storeRuns).toEqual(['history'])
    expect(listWslDriveUncConversions(dir)[0]?.rewrittenStores).toEqual([
      'history',
      'worktree-links'
    ])
  })
})
