// The file with the unsaved texts of paired servers can't be read at startup, and a WSL move writes it later.
import type * as FileOperations from '../../../shared/file-write/windows-retry-file-operations'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { pureClientDraftTabKey } from '../../../shared/workspace-session/pure-client-desktop-overlay'
import { unsavedDraftFiles } from '../../../shared/workspace-session/repeated-editor-files'
import type { PersistedOpenFile } from '../../../shared/workspace-session/workspace-session-state-types'
import {
  REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME,
  RemoteServerDesktopOverlayStore
} from './remote-server-desktop-overlay-store'

const locked = vi.hoisted(() => ({
  byAnotherProgram: false,
  lastRead: Promise.resolve(''),
  onSetAside: (_aside: string): void => {}
}))
vi.mock('../../../shared/file-write/windows-retry-file-operations', async (original) => {
  const actual = await original<typeof FileOperations>()
  return {
    ...actual,
    readTextFileWithWindowsRetryAsync: (filePath: string) =>
      (locked.lastRead = actual.readTextFileWithWindowsRetryAsync(filePath)),
    renameFileWithWindowsRetry: (...args: Parameters<typeof actual.renameFileWithWindowsRetry>) => {
      if (locked.byAnotherProgram && args[1].endsWith('.unreadable')) {
        throw Object.assign(new Error('locked'), { code: 'EBUSY' })
      }
      const renamed = actual.renameFileWithWindowsRetry(...args)
      if (args[1].endsWith('.unreadable')) {
        locked.onSetAside(args[1])
      }
      return renamed
    }
  }
})

const WS = 'repo::/ws'
const openWindows = ['main', 'second']
const file = (dirtyDraftContent: string): PersistedOpenFile => ({
  filePath: '/ws/a.txt',
  relativePath: 'a.txt',
  worktreeId: WS,
  language: 'plaintext',
  dirtyDraftContent
})
const draftsSet = (text: string) => ({
  draftsSet: { [pureClientDraftTabKey(WS, '/ws/a.txt')]: file(text) }
})

let directory: string
let path: string
let overlay: RemoteServerDesktopOverlayStore

async function launch(): Promise<void> {
  overlay = new RemoteServerDesktopOverlayStore()
  overlay.initialize(directory, { getLiveWindowKeys: () => openWindows })
  await overlay.ready()
}
const texts = (environmentId: string): (string | undefined)[] =>
  unsavedDraftFiles(overlay.getMerged(environmentId)?.openFilesWithDrafts?.[WS] ?? []).map(
    (row) => row.dirtyDraftContent
  )
const move = (): void =>
  overlay.stageMovedDrafts('wsl', {
    migrationId: 'move-1',
    drafts: { [WS]: [file('moved')] },
    isMovedWorkspace: () => true
  })

const filesEndingWith = (suffix: string): string[] =>
  readdirSync(directory).filter((name) => name.endsWith(suffix))

/** Reading a folder fails with another error than a missing file, on every platform. */
function makeUnreadable(): void {
  renameSync(path, `${path}.held`)
  mkdirSync(path)
}

function makeReadable(at = path): void {
  rmdirSync(at)
  renameSync(`${path}.held`, at)
}

beforeEach(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  directory = mkdtempSync(join(tmpdir(), 'orca-unreadable-overlay-'))
  path = join(directory, REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME)
  await launch()
  overlay.applyPatch('paired', 'main', draftsSet('typed offline'))
  overlay.applyPatch('other', 'main', draftsSet('typed in another'))
  overlay.dispose()
  makeUnreadable()
  await launch()
})

afterEach(() => {
  overlay.dispose()
  locked.byAnotherProgram = false
  locked.onSetAside = () => {}
  vi.restoreAllMocks()
  rmSync(directory, { recursive: true, force: true })
})

it('keeps the texts of every server when a move writes the file later', async () => {
  overlay.applyPatch('other', 'main', draftsSet('typed since'))
  expect(move).toThrow()
  // It read again, and must not see the file missing while the test puts it back.
  await expect(locked.lastRead).rejects.toThrow()

  makeReadable()
  await vi.waitFor(move)
  expect(texts('paired')).toEqual(['typed offline'])
  overlay.dispose()

  await launch()
  expect(texts('paired')).toEqual(['typed offline'])
  expect(texts('other')).toEqual(['typed since', 'typed in another'])
})

it('keeps the texts of every server when Orca quits right after the file became readable', async () => {
  overlay.applyPatch('other', 'main', draftsSet('typed since'))
  makeReadable()
  overlay.dispose()

  await launch()
  expect(texts('paired')).toEqual(['typed offline'])
  expect(texts('other')).toEqual(['typed since', 'typed in another'])
})

it('saves what was typed when Orca quits before the file could be read, and keeps the file', async () => {
  overlay.applyPatch('paired', 'main', draftsSet('typed since'))
  overlay.dispose()
  expect(filesEndingWith('.unreadable')).toHaveLength(1)

  await launch()
  expect(texts('paired')).toEqual(['typed since'])
})

it.each([
  ['typed in before', 'main', ['typed since']],
  ['typed in before by another window', 'second', ['typed since']],
  ['not typed in before', 'main', []],
  ['not typed in before, by another window', 'second', []]
])('keeps the late text of a file %s when typing goes on', async (_name, windowKey, before) => {
  before.forEach((text) => overlay.applyPatch('paired', 'main', draftsSet(text)))
  makeReadable()
  await vi.waitFor(move)
  overlay.applyPatch('paired', windowKey, draftsSet('typed on'), (key) => openWindows.includes(key))
  overlay.dispose()

  await launch()
  expect(texts('paired')).toEqual(expect.arrayContaining(['typed on', 'typed offline']))
})

it('offers the texts of a file set aside at quit once it can be read, and then lets go of it', async () => {
  overlay.applyPatch('paired', 'main', draftsSet('typed since'))
  overlay.dispose()
  makeReadable(join(directory, filesEndingWith('.unreadable')[0]!))

  await launch()
  expect(texts('paired')).toEqual(['typed since', 'typed offline'])
  expect(texts('other')).toEqual(['typed in another'])
  expect(filesEndingWith('.unreadable')).toHaveLength(1)
  overlay.dispose()
  expect(filesEndingWith('.unreadable')).toEqual([])

  await launch()
  expect(texts('paired')).toEqual(['typed since', 'typed offline'])
})

it('keeps every text when the file becomes readable while it is set aside', async () => {
  overlay.applyPatch('paired', 'main', draftsSet('typed since'))
  locked.onSetAside = makeReadable
  overlay.dispose()
  expect(filesEndingWith('.unreadable')).toEqual([])

  await launch()
  expect(texts('paired')).toEqual(['typed since', 'typed offline'])
  expect(texts('other')).toEqual(['typed in another'])
})

it('sets the file of a second such run beside that of the first', async () => {
  overlay.applyPatch('paired', 'main', draftsSet('typed first'))
  overlay.dispose()
  rmSync(`${path}.held`)
  makeUnreadable()
  await launch()
  overlay.applyPatch('paired', 'main', draftsSet('typed second'))
  overlay.dispose()
  expect(filesEndingWith('.unreadable')).toHaveLength(2)
})

it('saves what was typed when the unreadable file is gone at quit', async () => {
  overlay.applyPatch('paired', 'main', draftsSet('typed since'))
  rmdirSync(path)
  overlay.dispose()

  await launch()
  expect(texts('paired')).toEqual(['typed since'])
})

it('writes what was typed beside a file that can be neither read nor renamed at quit', async () => {
  overlay.applyPatch('paired', 'main', draftsSet('typed since'))
  locked.byAnotherProgram = true
  overlay.dispose()

  const [name, ...others] = filesEndingWith('.unsaved')
  expect(others).toEqual([])
  expect(readFileSync(join(directory, name!), 'utf8')).toContain('typed since')
  makeReadable()
  overlay.dispose()
  expect(readFileSync(path, 'utf8')).toContain('typed offline')

  await launch()
  expect(texts('paired')).toEqual(['typed offline', 'typed since'])
})

it('keeps every server when Orca quits before the first read ends', async () => {
  makeReadable()
  overlay = new RemoteServerDesktopOverlayStore()
  overlay.initialize(directory)
  overlay.applyPatch('other', 'main', draftsSet('typed at once'))
  overlay.dispose()

  await launch()
  expect(texts('paired')).toEqual(['typed offline'])
  expect(texts('other')).toEqual(['typed at once', 'typed in another'])
})

it.each(['while Orca runs', 'only at quit'])(
  'does not bring back a removed server when its file is read %s',
  async (when) => {
    overlay.remove('paired')
    makeReadable()
    if (when === 'while Orca runs') {
      await vi.waitFor(move)
      expect(texts('paired')).toEqual([])
    }
    overlay.dispose()

    await launch()
    expect(texts('paired')).toEqual([])
    expect(texts('other')).toEqual(['typed in another'])
  }
)

it('does not hand over again a move that the late read names as handed over', async () => {
  makeReadable()
  const drafts = { [WS]: [file('moved before')] }
  overlay = new RemoteServerDesktopOverlayStore()
  overlay.initialize(directory, { readMovedDrafts: () => drafts })
  await overlay.ready()
  overlay.stageMovedDrafts('other', {
    migrationId: 'move-before',
    drafts,
    isMovedWorkspace: () => true
  })
  expect(texts('other')).toContain('moved before')
  overlay.dispose()
  makeUnreadable()
  await launch()
  overlay.applyPatch('other', 'main', draftsSet('typed since'))
  makeReadable()
  await vi.waitFor(move)
  expect(overlay.isMoveHandedOver('other', 'move-before')).toBe(true)
})
