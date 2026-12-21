import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { wslMoveCutoverFixture } from '../../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { repo, WSL_MOVER_DISTRO } from '../../__fixtures__/wsl-mover/wsl-mover-profile-rows'
import type { Repo } from '../../../../shared/repository/repo-types'
import { loadWslMoveFence } from '../quiescence/wsl-move-scope-guard'
import { WSL_MOVED_CHAT_RECORD_FILE } from './wsl-moved-chat-record'
import { listAndRecordWslMovedProjects } from './wsl-moved-projects'

const REPO_PATH = `\\\\wsl.localhost\\${WSL_MOVER_DISTRO}\\home\\dev\\repo-1`
const MOVED = {
  kind: 'repo',
  id: 'repo-1',
  displayName: 'repo-1',
  path: REPO_PATH,
  distro: WSL_MOVER_DISTRO
} as const

let userDataPath: string
const recordFile = (): string => join(userDataPath, WSL_MOVED_CHAT_RECORD_FILE)
const recorded = (): unknown => JSON.parse(readFileSync(recordFile(), 'utf8')).projects

type FolderRow = Parameters<typeof listAndRecordWslMovedProjects>[1] extends () => infer R
  ? R extends { folderWorkspaces: readonly (infer F)[] }
    ? F
    : never
  : never
const list = (repos: Repo[], folderWorkspaces: FolderRow[] = []) =>
  listAndRecordWslMovedProjects(userDataPath, () => ({ repos, folderWorkspaces }))
const FOLDER_PATH = `\\\\wsl.localhost\\${WSL_MOVER_DISTRO}\\srv\\folder-1`
const folder: FolderRow = { id: 'folder-1', name: 'Folder one', folderPath: FOLDER_PATH }

function seedRetainedMove(): void {
  seedWslMoveCutover(userDataPath, wslMoveCutoverFixture('move-1', 'retained'))
  loadWslMoveFence(userDataPath)
}

beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'wsl-moved-chat-record-'))
})
afterEach(() => {
  loadWslMoveFence(mkdtempSync(join(tmpdir(), 'wsl-moved-chat-record-empty-')))
  rmSync(userDataPath, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('listAndRecordWslMovedProjects', () => {
  it('records a retained row as a moved project the first time it lists', async () => {
    seedRetainedMove()

    await expect(list([repo('repo-1', REPO_PATH)])).resolves.toEqual([MOVED])
    expect(recorded()).toEqual([MOVED])
  })

  it('records once: listing again rewrites nothing', async () => {
    seedRetainedMove()
    await list([repo('repo-1', REPO_PATH)])
    const first = statSync(recordFile(), { bigint: true })

    await list([repo('repo-1', REPO_PATH)])

    const second = statSync(recordFile(), { bigint: true })
    expect([second.ino, second.mtimeNs]).toEqual([first.ino, first.mtimeNs])
    expect(recorded()).toEqual([MOVED])
  })

  it('keeps listing the moved project once its retained row is gone', async () => {
    seedRetainedMove()
    await list([repo('repo-1', REPO_PATH)])

    await expect(list([])).resolves.toEqual([MOVED])
    expect(recorded()).toEqual([MOVED])
  })

  it('drops a project its local row shows was brought back here', async () => {
    seedRetainedMove()
    await list([repo('repo-1', REPO_PATH)])
    // An undo, by this build or an older one, lifts the journal and leaves the row a normal project.
    loadWslMoveFence(mkdtempSync(join(tmpdir(), 'wsl-moved-chat-record-released-')))

    await expect(list([repo('repo-1', REPO_PATH)])).resolves.toEqual([])
    expect(recorded()).toEqual([])
  })

  it('keeps the record while the move journal is unreadable', async () => {
    seedRetainedMove()
    await list([repo('repo-1', REPO_PATH)])
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    writeFileSync(join(userDataPath, 'orcad-migration-cutovers-wsl', 'corrupt.json'), '{')
    loadWslMoveFence(userDataPath)

    // The row lists as its journal says (not at all), as before the record existed.
    await expect(list([repo('repo-1', REPO_PATH)])).resolves.toEqual([])
    expect(recorded()).toEqual([MOVED])
  })

  it("never overwrites another version's record", async () => {
    seedRetainedMove()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const newer = JSON.stringify({ version: 2, projects: [] })
    writeFileSync(recordFile(), newer)

    await expect(list([repo('repo-1', REPO_PATH)])).resolves.toEqual([MOVED])
    expect(readFileSync(recordFile(), 'utf8')).toBe(newer)
  })

  it('drops a project undone and then removed before it listed again', async () => {
    seedRetainedMove()
    await list([repo('repo-1', REPO_PATH)])
    // The undo lifts the journal, then the now-normal row is removed, all before the next listing.
    loadWslMoveFence(mkdtempSync(join(tmpdir(), 'wsl-moved-chat-record-undone-')))

    await expect(list([])).resolves.toEqual([])
    expect(recorded()).toEqual([])
  })

  it('records a moved folder and keeps listing it without its row', async () => {
    seedWslMoveCutover(
      userDataPath,
      wslMoveCutoverFixture(
        'move-1',
        'retained',
        {},
        { repoIds: [], folderWorkspaceIds: ['folder-1'] }
      )
    )
    loadWslMoveFence(userDataPath)
    const moved = {
      kind: 'folder',
      id: 'folder-1',
      displayName: 'Folder one',
      path: FOLDER_PATH,
      distro: WSL_MOVER_DISTRO
    }

    await expect(list([], [folder])).resolves.toEqual([moved])
    await expect(list([], [])).resolves.toEqual([moved])
    expect(recorded()).toEqual([moved])
  })

  it('before the journal loads, lists rows as they say and keeps the record', async () => {
    writeFileSync(recordFile(), JSON.stringify({ version: 1, projects: [MOVED] }))
    vi.resetModules()
    // A fresh module graph: the move journal has not been loaded in it yet.
    const fresh = await import('./wsl-moved-projects')
    const listFresh = (repos: Repo[]) =>
      fresh.listAndRecordWslMovedProjects(userDataPath, () => ({ repos, folderWorkspaces: [] }))

    await expect(listFresh([repo('repo-1', REPO_PATH)])).resolves.toEqual([])
    expect(recorded()).toEqual([MOVED])
    // Row gone: nothing proves an undo, so the record still lists it.
    await expect(listFresh([])).resolves.toEqual([MOVED])
    expect(recorded()).toEqual([MOVED])
  })

  it('never rewrites a newer or partly unparseable record', async () => {
    seedRetainedMove()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const newer = JSON.stringify({ version: 2, projects: [{ ...MOVED, id: 'repo-2' }] })
    writeFileSync(recordFile(), newer)

    await expect(list([repo('repo-1', REPO_PATH)])).resolves.toEqual([MOVED])
    expect(readFileSync(recordFile(), 'utf8')).toBe(newer)

    const partly = JSON.stringify({
      version: 1,
      projects: [{ ...MOVED, id: 'repo-2' }, { kind: 'x' }]
    })
    writeFileSync(recordFile(), partly)
    await expect(list([repo('repo-1', REPO_PATH)])).resolves.toEqual([MOVED])
    expect(readFileSync(recordFile(), 'utf8')).toBe(partly)
  })
})
