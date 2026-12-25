// What happens to a paired server's stored unsaved texts when its connection is retired.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import { RuntimeHostStatusOwner } from '../../../shared/remote-runtime/host-status/runtime-host-status-owner'
import { getDefaultWorkspaceSession } from '../../../shared/orca-profiles/constants'
import { pureClientDraftTabKey } from '../../../shared/workspace-session/pure-client-desktop-overlay'
import { unsavedDraftFiles } from '../../../shared/workspace-session/repeated-editor-files'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { RemoteServerLayoutManager } from './remote-server-layout-client'
import { forgetServersExcept } from './remote-server-removed-servers'

const ENV = 'env-retired'
const WS = 'repo::/ws'
const FILE = '/ws/a.txt'

let profileDir: string
let layouts: RemoteServerLayoutManager
let saved: WorkspaceSessionState
let windows: string[]

async function launch(whileLoading?: () => void): Promise<void> {
  layouts = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
  layouts.partitions.initialize(profileDir, {
    getLiveWindowKeys: () => windows,
    readStoredSession: () => saved,
    onHandBackToStore: (_hostId, session) => {
      saved = session
    }
  })
  whileLoading?.()
  await layouts.partitions.ready()
}

/** Every unsaved text a window starting now would read. */
const storedTexts = (): (string | undefined)[] =>
  unsavedDraftFiles(
    (layouts.partitions.readLastSeenSession(toRuntimeExecutionHostId(ENV), saved) ?? saved)
      .openFilesByWorktree?.[WS] ?? []
  ).map((file) => file.dirtyDraftContent)

const draft = (text: string) => ({
  [pureClientDraftTabKey(WS, FILE)]: {
    filePath: FILE,
    relativePath: 'a.txt',
    worktreeId: WS,
    language: 'plaintext',
    dirtyDraftContent: text
  }
})

const settle = (): boolean =>
  layouts.partitions.setHandoverSettled(
    ENV,
    true,
    { [WS]: { worktreeId: WS, groups: [], tabs: [], editorFiles: [], browserTabs: [] } },
    saved
  )

async function restart(): Promise<void> {
  layouts.partitions.dispose()
  await launch()
}

/** The app's own connection status for the server, which closing the connection retires. */
const connection = (pairingRevision: number): RuntimeHostStatusOwner =>
  new RuntimeHostStatusOwner({
    environmentId: ENV,
    pairingRevision,
    request: () => new Promise(() => {}),
    verified: () => true,
    publish: (snapshot) => layouts.handleStatus(snapshot)
  })

beforeEach(async () => {
  profileDir = mkdtempSync(join(tmpdir(), 'orca-retired-texts-'))
  saved = getDefaultWorkspaceSession()
  windows = ['main']
  await launch()
  layouts.partitions.onPureClientActivated(ENV)
  settle()
})

afterEach(() => {
  layouts.partitions.dispose()
  rmSync(profileDir, { recursive: true, force: true })
})

describe.each([
  ['pairing the same server again', 2],
  ['Disconnect and then Connect', 1]
])('over %s', (_, nextRevision) => {
  const reconnect = (): void => {
    connection(1).dispose()
    connection(nextRevision).activate()
  }

  it('keeps the text an open window shows', async () => {
    layouts.partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsSet: draft('typed') })
    reconnect()
    expect(storedTexts()).toEqual(['typed'])

    layouts.partitions.onPureClientActivated(ENV)
    settle()
    expect(storedTexts()).toEqual(['typed'])

    await restart()
    expect(storedTexts()).toEqual(['typed'])
  })

  it('keeps the text no open window shows', async () => {
    layouts.partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsSet: draft('typed') })
    await restart()
    reconnect()
    // The window saves its tabs without the text, which it never had.
    saved = { ...saved, unifiedTabs: { [WS]: [] }, openFilesByWorktree: { [WS]: [] } }
    layouts.partitions.onPureClientActivated(ENV)
    settle()
    expect(storedTexts()).toEqual(['typed'])

    await restart()
    expect(storedTexts()).toEqual(['typed'])
  })
})

it('keeps a text typed while disconnected beside a kept one of the same file', async () => {
  layouts.partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsSet: draft('kept') })
  await restart()
  connection(1).dispose()
  const [typed] = Object.values(draft('typed while disconnected'))
  saved = { ...saved, unifiedTabs: { [WS]: [] }, openFilesByWorktree: { [WS]: [typed!] } }
  layouts.partitions.onPureClientActivated(ENV)
  settle()
  expect(storedTexts()).toEqual(['typed while disconnected', 'kept'])
})

it('gives the text back once when Orca was closed while disconnected', async () => {
  layouts.partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsSet: draft('typed') })
  connection(1).dispose()
  await restart()
  expect(storedTexts()).toEqual(['typed'])

  layouts.partitions.onPureClientActivated(ENV)
  settle()
  layouts.partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsSet: draft('typed on') })
  expect(storedTexts()).toEqual(['typed on'])
})

it('does not bring back a text the window discarded while disconnected', () => {
  layouts.partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsSet: draft('typed') })
  connection(1).dispose()
  saved = { ...saved, openFilesByWorktree: { [WS]: [] } }
  layouts.partitions.onPureClientActivated(ENV)
  settle()
  expect(storedTexts()).toEqual([])
})

it('lists a stored text for the Remove dialog without counting it as read by a window', async () => {
  const typed = Object.values(draft('typed'))[0]!
  layouts.partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsSet: draft('typed') })
  await restart()
  connection(1).dispose()
  saved = { ...saved, unifiedTabs: { [WS]: [] }, openFilesByWorktree: { [WS]: [typed] } }
  const files = (): Promise<string[]> => layouts.partitions.overlay.listUnsavedFiles(ENV)
  expect(await files()).toHaveLength(1)

  saved = { ...saved, openFilesByWorktree: { [WS]: [] } }
  layouts.partitions.onPureClientActivated(ENV)
  settle()
  expect(await files()).toHaveLength(1)
  expect(storedTexts()).toEqual(['typed'])
})

it('drops the unsaved texts of a removed server', async () => {
  layouts.partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsSet: draft('typed') })
  await restart()
  connection(1).dispose()
  layouts.forgetEnvironment(ENV, { removeLastSeen: true })
  await restart()
  expect(storedTexts()).toEqual([])
})

it('forgets a kept text that a window saved and then discarded before it settled', async () => {
  const typed = Object.values(draft('typed'))[0]!
  layouts.partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsSet: draft('typed') })
  await restart()
  connection(1).dispose()
  for (const files of [[typed], []]) {
    saved = { ...saved, unifiedTabs: { [WS]: [] }, openFilesByWorktree: { [WS]: files } }
    layouts.partitions.overlay.noteSavedSession(ENV)
  }
  layouts.partitions.onPureClientActivated(ENV)
  settle()
  expect(storedTexts()).toEqual([])
})

it('keeps only the newer text when a second window typed on', () => {
  windows = ['main', 'w2']
  for (const [windowKey, text] of [
    ['main', 'a'],
    ['w2', 'a'],
    ['w2', 'ab']
  ] as const) {
    layouts.partitions.applyDesktopOverlayPatch(ENV, windowKey, { draftsSet: draft(text) })
  }
  connection(1).dispose()
  expect(storedTexts()).toEqual(['ab'])
})

it('keeps a text over two disconnects while no window shows it', async () => {
  layouts.partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsSet: draft('typed') })
  await restart()
  for (let round = 0; round < 2; round++) {
    connection(1).dispose()
    saved = { ...saved, unifiedTabs: { [WS]: [] }, openFilesByWorktree: { [WS]: [] } }
    layouts.partitions.onPureClientActivated(ENV)
    settle()
  }
  expect(storedTexts()).toEqual(['typed'])
})

it('keeps a text the window holds but shows in no tab yet', () => {
  const waiting = Object.entries(draft('typed')).map(([key, file]) => [
    key,
    { ...file, waiting: true }
  ])
  layouts.partitions.applyDesktopOverlayPatch(ENV, 'main', {
    draftsSet: Object.fromEntries(waiting)
  })
  connection(1).dispose()
  saved = { ...saved, unifiedTabs: { [WS]: [] }, openFilesByWorktree: { [WS]: [] } }
  layouts.partitions.onPureClientActivated(ENV)
  settle()
  expect(storedTexts()).toEqual(['typed'])
})

it('does not bring back an old text of the saved session', () => {
  saved = { ...saved, openFilesByWorktree: { [WS]: Object.values(draft('old')) } }
  layouts.partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsSet: draft('typed on') })
  connection(1).dispose()
  expect(storedTexts()).toEqual(['typed on'])
})

it('keeps the text when the connection is retired while the files still load', async () => {
  layouts.partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsSet: draft('typed') })
  layouts.partitions.dispose()
  await launch(() => connection(1).dispose())
  expect(storedTexts()).toEqual(['typed'])
})

it('does not count a discarded text the frozen saved session still holds', async () => {
  saved = { ...saved, openFilesByWorktree: { [WS]: Object.values(draft('old')) } }
  expect(await layouts.partitions.overlay.listUnsavedFiles(ENV)).toEqual([])
})

it('counts the texts of a move in progress', async () => {
  layouts.partitions.overlay.stageMovedDrafts(ENV, {
    migrationId: 'move',
    drafts: { [WS]: Object.values(draft('moving')) },
    isMovedWorkspace: () => true
  })
  expect(await layouts.partitions.overlay.listUnsavedFiles(ENV)).toHaveLength(1)
})

it('drops the unsaved texts of a server removed outside the app, and only those', async () => {
  layouts.partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsSet: draft('typed') })
  await restart()
  await forgetServersExcept(layouts, (id) => id === ENV)
  expect(storedTexts()).toEqual(['typed'])

  await forgetServersExcept(layouts, () => false)
  await restart()
  expect(storedTexts()).toEqual([])
})
