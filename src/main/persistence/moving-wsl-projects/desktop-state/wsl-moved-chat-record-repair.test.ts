import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { seedWslMoveCutover } from '../../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { wslMoveCutoverFixture } from '../../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { loadNoWslMoves } from '../../__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import { WSL_MOVED_CHAT_RECORD_FILE } from './wsl-moved-chat-record'
import { loadWslMoveFenceAndMovedChats } from './wsl-moved-chat-record-startup'
import { canProveRepoIdsNotWslMoved, isRecordedWslMovedRepo } from './wsl-moved-chat-record-lookup'
import { listAndRecordWslMovedProjects } from './wsl-moved-projects'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    cleanup()
  }
  vi.restoreAllMocks()
})

function movedProfile(record: string): string {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const dir = mkdtempSync(join(tmpdir(), 'wsl-moved-record-repair-'))
  cleanups.push(loadNoWslMoves(), () => rmSync(dir, { recursive: true, force: true }))
  seedWslMoveCutover(dir, wslMoveCutoverFixture('move-1', 'retained'))
  writeFileSync(join(dir, WSL_MOVED_CHAT_RECORD_FILE), record)
  return dir
}

it.each([
  ['truncated', '{"version":1,"proj'],
  ['versionless', '{}']
])(
  'rebuilds a %s record from the journal at startup and keeps the damaged file',
  async (_label, raw) => {
    const dir = movedProfile(raw)

    await loadWslMoveFenceAndMovedChats(dir)

    expect(canProveRepoIdsNotWslMoved()).toBe(true)
    expect(isRecordedWslMovedRepo('repo-1')).toBe(true)
    expect(
      readdirSync(dir).some((name) => name.startsWith(`${WSL_MOVED_CHAT_RECORD_FILE}.damaged-`))
    ).toBe(true)
  }
)

it("never rewrites another version's record, and still lists the journal's row-less projects", async () => {
  const newer = JSON.stringify({ version: 2, projects: [] })
  const dir = movedProfile(newer)

  await loadWslMoveFenceAndMovedChats(dir)
  const listed = await listAndRecordWslMovedProjects(dir, () => ({
    repos: [],
    folderWorkspaces: []
  }))

  expect(canProveRepoIdsNotWslMoved()).toBe(false)
  expect(readFileSync(join(dir, WSL_MOVED_CHAT_RECORD_FILE), 'utf8')).toBe(newer)
  expect(listed).toEqual([
    {
      kind: 'repo',
      id: 'repo-1',
      displayName: 'repo-1',
      path: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo-1',
      distro: 'Ubuntu'
    }
  ])
})

it.each([
  ['a projects map', { version: 2, projects: {} }],
  ['no projects list', { version: 2, entries: [] }]
])('leaves a newer record with %s untouched', async (_label, record) => {
  const newer = JSON.stringify(record)
  const dir = movedProfile(newer)

  await loadWslMoveFenceAndMovedChats(dir)

  expect(canProveRepoIdsNotWslMoved()).toBe(false)
  expect(readFileSync(join(dir, WSL_MOVED_CHAT_RECORD_FILE), 'utf8')).toBe(newer)
  expect(readdirSync(dir).some((name) => name.includes('.damaged-'))).toBe(false)
})

it('rebuilds a record damaged after startup when the projects list', async () => {
  const dir = movedProfile(JSON.stringify({ version: 1, projects: [] }))
  await loadWslMoveFenceAndMovedChats(dir)
  writeFileSync(join(dir, WSL_MOVED_CHAT_RECORD_FILE), '{')

  await listAndRecordWslMovedProjects(dir, () => ({ repos: [], folderWorkspaces: [] }))

  expect(canProveRepoIdsNotWslMoved()).toBe(true)
})

it('records a row-less project the journal names and a lagging record lacks', async () => {
  const dir = movedProfile(JSON.stringify({ version: 1, projects: [] }))
  await loadWslMoveFenceAndMovedChats(dir)

  await listAndRecordWslMovedProjects(dir, () => ({ repos: [], folderWorkspaces: [] }))

  const written = JSON.parse(readFileSync(join(dir, WSL_MOVED_CHAT_RECORD_FILE), 'utf8'))
  expect(written.projects.map((project: { id: string }) => project.id)).toEqual(['repo-1'])
})
