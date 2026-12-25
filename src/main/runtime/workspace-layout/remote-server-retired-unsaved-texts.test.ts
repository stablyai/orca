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

const ENV = 'env-retired'
const WS = 'repo::/ws'
const FILE = '/ws/a.txt'

let profileDir: string
let layouts: RemoteServerLayoutManager
let saved: WorkspaceSessionState

async function launch(): Promise<void> {
  layouts = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
  layouts.partitions.initialize(profileDir, {
    getLiveWindowKeys: () => ['main'],
    readStoredSession: () => saved,
    onHandBackToStore: (_hostId, session) => {
      saved = session
    }
  })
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
  layouts.partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsSet: draft('typed') })
  await restart()
  connection(1).dispose()
  saved = { ...saved, unifiedTabs: { [WS]: [] }, openFilesByWorktree: { [WS]: [] } }
  const files = (): string[] => layouts.partitions.overlay.listUnsavedFiles(ENV, saved)
  expect(files()).toHaveLength(1)

  layouts.partitions.onPureClientActivated(ENV)
  settle()
  expect(files()).toHaveLength(1)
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
