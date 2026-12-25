// The file with the unsaved texts of paired servers can't be read at startup, and a WSL move writes it later.
import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmdirSync, rmSync } from 'node:fs'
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

const WS = 'repo::/ws'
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
  overlay.initialize(directory)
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

function makeReadable(): void {
  rmdirSync(path)
  renameSync(`${path}.held`, path)
}

beforeEach(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  directory = mkdtempSync(join(tmpdir(), 'orca-unreadable-overlay-'))
  path = join(directory, REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME)
  await launch()
  overlay.applyPatch('paired', 'main', draftsSet('typed offline'))
  overlay.applyPatch('other', 'main', draftsSet('typed in another'))
  overlay.dispose()
  renameSync(path, `${path}.held`)
  // Reading a folder fails with another error than a missing file, on every platform.
  mkdirSync(path)
  await launch()
})

afterEach(() => {
  overlay.dispose()
  vi.restoreAllMocks()
  rmSync(directory, { recursive: true, force: true })
})

it('keeps the texts of every server when a move writes the file later', async () => {
  overlay.applyPatch('other', 'main', draftsSet('typed since'))
  expect(move).toThrow()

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
  expect(readdirSync(directory)).toContain(`${REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME}.unreadable`)

  await launch()
  expect(texts('paired')).toEqual(['typed since'])
})
