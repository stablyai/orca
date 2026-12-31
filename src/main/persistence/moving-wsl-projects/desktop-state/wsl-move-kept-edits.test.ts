import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import type { PersistedOpenFile } from '#shared/workspace-session/workspace-session-state-types'
import type { WslMoveCutover } from '#shared/wsl-move/wsl-move-cutover'
import { wslMoveCutoverFixture } from '../../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { listWslMoveKeptEdits } from './wsl-move-kept-edits'

const UNC = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\app'
const LOCAL_ID = `app::${UNC}`
const HOST_ID = 'app::/home/dev/app'
const ENV = 'wsl:Ubuntu'

let userDataPath: string

const draft = (dirtyDraftContent: string, extra: Partial<PersistedOpenFile> = {}) => ({
  filePath: `${UNC}\\src\\a.txt`,
  relativePath: 'src\\a.txt',
  worktreeId: LOCAL_ID,
  language: 'plaintext',
  dirtyDraftContent,
  ...extra
})

const sshDraft = draft('ssh', { filePath: '/srv/b.txt', externalSshTargetId: 'box' })

const list = (editsHandedOver: boolean, files: PersistedOpenFile[], owner = LOCAL_ID) =>
  listWslMoveKeptEdits(
    {
      getWorkspaceSession: () => ({
        ...getDefaultWorkspaceSession(),
        openFilesByWorktree: { [owner]: files }
      })
    },
    userDataPath,
    () => editsHandedOver
  )

const move = (id: string, phase: WslMoveCutover['phase'], extra: Partial<WslMoveCutover> = {}) =>
  seedWslMoveCutover(userDataPath, wslMoveCutoverFixture(id, phase, extra, { repoIds: ['app'] }))

beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'wsl-kept-edits-'))
})

afterEach(() => rmSync(userDataPath, { recursive: true, force: true }))

it('names each text an older move left as its host does, and keeps other hosts’ files as they are', () => {
  move('move-1', 'retained')
  const stranded = draft('two')
  const kept = list(false, [{ ...draft('one'), strandedDrafts: [stranded] }, sshDraft])
  expect(
    kept.map(({ projectName, environmentId, file }) => [
      projectName,
      environmentId,
      file.worktreeId,
      file.filePath,
      file.relativePath,
      file.runtimeEnvironmentId,
      file.dirtyDraftContent
    ])
  ).toEqual([
    ['app', ENV, HOST_ID, '/home/dev/app/src/a.txt', 'src/a.txt', ENV, 'one'],
    ['app', ENV, HOST_ID, '/home/dev/app/src/a.txt', 'src/a.txt', ENV, 'two'],
    ['app', ENV, HOST_ID, '/srv/b.txt', 'src\\a.txt', undefined, 'ssh']
  ])
  expect(new Set(kept.map(({ id }) => id)).size).toBe(3)
})

it('keeps an empty unsaved draft and leaves out files without a draft', () => {
  move('move-1', 'retained')
  const kept = list(false, [draft(''), { ...draft('clean'), dirtyDraftContent: undefined }])
  expect(kept).toHaveLength(1)
  expect(kept[0]?.file.dirtyDraftContent).toBe('')
})

it('leaves out what a move brought along itself, except other hosts’ files', () => {
  move('move-1', 'retained')
  expect(list(true, [draft('one'), sshDraft]).map(({ file }) => file.dirtyDraftContent)).toEqual([
    'ssh'
  ])
})

it.each(['\\\\nas\\work\\app', '\\\\wsl.localhost\\Debian\\home\\dev\\app'])(
  'lists the texts of a workspace that stayed behind on %s, as files of no host to ask',
  (path) => {
    move('move-1', 'retained')
    const filePath = `${path}\\a.txt`
    const [kept, ...others] = list(true, [draft('one', { filePath })], `app::${path}`)
    expect(others).toEqual([])
    expect(kept?.file).toMatchObject({ filePath, dirtyDraftContent: 'one' })
    expect(kept?.file.runtimeEnvironmentId).toBeUndefined()
  }
)

it('names the texts of a folder workspace as its host does', () => {
  seedWslMoveCutover(
    userDataPath,
    wslMoveCutoverFixture('move-1', 'retained', {}, { repoIds: [], folderWorkspaceIds: ['notes'] })
  )
  const local = draft('one', {
    filePath: '\\\\wsl.localhost\\Ubuntu\\srv\\notes\\n.md',
    relativePath: 'n.md',
    worktreeId: 'folder:notes'
  })
  expect(list(false, [local], 'folder:notes')).toMatchObject([
    {
      projectName: 'notes',
      file: {
        worktreeId: 'folder:notes',
        filePath: '/srv/notes/n.md',
        runtimeEnvironmentId: ENV
      }
    }
  ])
  expect(list(true, [local], 'folder:notes')).toEqual([])
})

it('waits for the newest move of a project to reach the host', () => {
  move('move-1', 'retained')
  move('move-2', 'quiesced', { supersedesMigrationId: 'move-1' })
  expect(list(false, [draft('one')])).toEqual([])
})
