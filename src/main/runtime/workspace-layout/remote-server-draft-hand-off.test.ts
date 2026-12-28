// Which copy of an unsaved text main keeps when a window lets go of it.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import type { WorkspaceShare } from '#shared/window-ownership/window-group-claims'
import { MAIN_WINDOW_KEY } from '#shared/window-ownership/window-claims'
import {
  pureClientDraftTabKey,
  type PureClientDesktopOverlayPatch
} from '#shared/workspace-session/pure-client-desktop-overlay'
import type { PersistedOpenFile } from '#shared/workspace-session/workspace-session-state-types'
import { queueOverlayChanges } from '../../../preload/api/workspaces/session-bridge'
import { REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME } from './remote-server-desktop-overlay-store'
import { RemoteServerLayoutCache } from './remote-server-layout-cache'
import { applyRemoteDesktopOverlayPatch } from './remote-server-overlay-drafts'
import { RemoteServerPureClientPartitions } from './remote-server-pure-client-partitions'

const ENV = 'env-hand-off'
const WS = 'repo::/ws'
const POP_OUT = 'pop-out'
const file = {
  filePath: '/ws/a.txt',
  relativePath: 'a.txt',
  worktreeId: WS,
  language: 'plaintext'
}
const KEY = pureClientDraftTabKey(WS, file.filePath)
const groups = (...ids: string[]): WorkspaceShare => ({ kind: 'groups', groupIds: new Set(ids) })

let profileDir: string
let partitions: RemoteServerPureClientPartitions
let cache: RemoteServerLayoutCache
let shares: Record<string, WorkspaceShare>

/** The server's layout: the groups that show the file. */
function showFileIn(...groupIds: string[]): void {
  cache = new RemoteServerLayoutCache(ENV)
  const applied = cache.applyFrame({
    type: 'snapshot',
    epoch: 'ep-1',
    seq: 1,
    workspaces: [
      {
        key: WS,
        layout: {
          worktreeId: WS,
          groups: ['g-1', 'g-2'].map((id) => ({
            id,
            tabIds: groupIds.includes(id) ? [`tab-${id}`] : []
          })),
          tabs: groupIds.map((id) => ({
            id: `tab-${id}`,
            kind: 'editor',
            entityId: file.filePath,
            executionHostId: 'local',
            createdAt: 1,
            customTitle: null,
            color: null
          })),
          editorFiles: groupIds.length > 0 ? [file] : [],
          browserTabs: []
        }
      }
    ]
  })
  expect(applied.kind).toBe('reset')
}

const send = (windowKey: string, patch: PureClientDesktopOverlayPatch): boolean =>
  applyRemoteDesktopOverlayPatch(
    {
      cacheFor: () => cache,
      shareForWindow: (key) => shares[key] ?? { kind: 'none' },
      partitions
    },
    ENV,
    windowKey,
    patch
  )
const type = (windowKey: string, text: string): boolean =>
  send(windowKey, { draftsSet: { [KEY]: { ...file, dirtyDraftContent: text } } })
/** Typed over a clean copy, by a window that never had the text main stores. */
const typeOverClean = (windowKey: string, text: string): boolean =>
  send(windowKey, {
    draftsSet: { [KEY]: { ...file, dirtyDraftContent: text, startedHere: true } }
  })
const leave = (windowKey: string): boolean => send(windowKey, { draftsRemove: [KEY] })
const saveOrDiscard = (windowKey: string): boolean =>
  send(windowKey, { draftsRemove: [KEY], draftsEnded: [KEY] })
const keptText = (): string | undefined =>
  partitions.readDesktopOverlay(ENV)?.openFilesWithDrafts?.[WS]?.[0]?.dirtyDraftContent

const keptFile = (): PersistedOpenFile | undefined =>
  partitions.readDesktopOverlay(ENV)?.openFilesWithDrafts?.[WS]?.[0]

/** Both windows come back under the keys they had. */
async function startOrca(
  getLiveWindowKeys = () => [MAIN_WINDOW_KEY, POP_OUT],
  runId?: string
): Promise<void> {
  partitions = new RemoteServerPureClientPartitions()
  partitions.overlay.setDesktopRun(runId)
  partitions.initialize(profileDir, { getLiveWindowKeys })
  await partitions.ready()
  partitions.onPureClientActivated(ENV)
}
async function restartOrca(): Promise<void> {
  partitions.dispose()
  await startOrca()
}

beforeEach(async () => {
  profileDir = mkdtempSync(join(tmpdir(), 'draft-hand-off-'))
  await startOrca()
  shares = { [MAIN_WINDOW_KEY]: groups('g-1'), [POP_OUT]: groups('g-2') }
})

afterEach(() => {
  partitions.dispose()
  rmSync(profileDir, { recursive: true, force: true })
})

it('forgets a text saved or discarded here while another window shows the file', () => {
  showFileIn('g-2')
  type(MAIN_WINDOW_KEY, 'left')
  leave(MAIN_WINDOW_KEY)
  expect(keptText()).toBe('left')

  type(MAIN_WINDOW_KEY, 'discarded')
  saveOrDiscard(MAIN_WINDOW_KEY)
  expect(keptText()).toBeUndefined()
})

it('forgets a removed text whose file this window still shows, or no window shows', () => {
  showFileIn('g-1', 'g-2')
  type(MAIN_WINDOW_KEY, 'saved')
  leave(MAIN_WINDOW_KEY)
  expect(keptText()).toBeUndefined()

  showFileIn()
  type(MAIN_WINDOW_KEY, 'closed')
  leave(MAIN_WINDOW_KEY)
  expect(keptText()).toBeUndefined()

  shares = { [MAIN_WINDOW_KEY]: { kind: 'none' } }
  type(MAIN_WINDOW_KEY, 'closed')
  leave(MAIN_WINDOW_KEY)
  expect(keptText()).toBeUndefined()
})

it('keeps a moved text no tab shows for the window that has the workspace now', () => {
  showFileIn()
  shares = { [MAIN_WINDOW_KEY]: { kind: 'none' }, [POP_OUT]: { kind: 'all' } }
  const moved = { ...file, dirtyDraftContent: 'moved', fromProjectMove: true as const }
  send(MAIN_WINDOW_KEY, { draftsSet: { [KEY]: moved } })
  leave(MAIN_WINDOW_KEY)
  expect(keptText()).toBe('moved')
  saveOrDiscard(POP_OUT)
  expect(keptText()).toBeUndefined()
})

it('forgets a removed text in the window that shows the whole workspace', () => {
  showFileIn('g-1')
  shares = { [MAIN_WINDOW_KEY]: { kind: 'all' } }
  type(MAIN_WINDOW_KEY, 'saved')
  leave(MAIN_WINDOW_KEY)
  expect(keptText()).toBeUndefined()
})

it('keeps no older copy once the new window stored a newer text', () => {
  showFileIn('g-2')
  type(MAIN_WINDOW_KEY, 'older')
  type(POP_OUT, 'newer')
  leave(MAIN_WINDOW_KEY)
  expect(keptText()).toBe('newer')

  showFileIn('g-1', 'g-2')
  shares = { [MAIN_WINDOW_KEY]: groups('g-2'), [POP_OUT]: { kind: 'none' } }
  saveOrDiscard(POP_OUT)
  expect(keptText()).toBeUndefined()
})

it('does not bring back a text the second window stored once the main window saved or discarded it', async () => {
  showFileIn('g-1', 'g-2')
  type(POP_OUT, 'typed')
  await restartOrca()
  expect(keptText()).toBe('typed')

  type(MAIN_WINDOW_KEY, 'typed more')
  saveOrDiscard(MAIN_WINDOW_KEY)
  await restartOrca()
  expect(keptText()).toBeUndefined()
})

it('keeps both texts when two windows held different ones for a file', async () => {
  showFileIn('g-1', 'g-2')
  type(MAIN_WINDOW_KEY, 'main text')
  type(POP_OUT, 'second text')
  await restartOrca()
  expect(keptFile()).toMatchObject({
    dirtyDraftContent: 'second text',
    strandedDrafts: [{ dirtyDraftContent: 'main text' }]
  })
})

it('keeps the stored text beside one typed over a clean copy, also once that one is saved', async () => {
  showFileIn('g-2')
  type(MAIN_WINDOW_KEY, 'stored')
  leave(MAIN_WINDOW_KEY)
  showFileIn('g-1')
  shares = { [MAIN_WINDOW_KEY]: { kind: 'all' } }
  typeOverClean(MAIN_WINDOW_KEY, 'x')
  typeOverClean(MAIN_WINDOW_KEY, 'xy')
  expect(keptFile()).toMatchObject({
    dirtyDraftContent: 'xy',
    strandedDrafts: [{ dirtyDraftContent: 'stored' }]
  })
  await restartOrca()
  expect(keptFile()).toMatchObject({
    dirtyDraftContent: 'xy',
    strandedDrafts: [{ dirtyDraftContent: 'stored' }]
  })

  typeOverClean(MAIN_WINDOW_KEY, 'xyz')
  saveOrDiscard(MAIN_WINDOW_KEY)
  await restartOrca()
  expect(keptFile()?.strandedDrafts ?? [keptFile()]).toMatchObject([
    { dirtyDraftContent: 'stored' }
  ])
})

it('keeps the stored text beside one typed over a clean copy when that one leaves', () => {
  showFileIn('g-2')
  type(MAIN_WINDOW_KEY, 'stored')
  leave(MAIN_WINDOW_KEY)
  typeOverClean(MAIN_WINDOW_KEY, 'typed')
  leave(MAIN_WINDOW_KEY)
  expect(keptFile()).toMatchObject({
    dirtyDraftContent: 'typed',
    strandedDrafts: [{ dirtyDraftContent: 'stored' }]
  })
})

it('makes no second copy of a text the new window took over before the old one let go', () => {
  showFileIn('g-2')
  typeOverClean(MAIN_WINDOW_KEY, 'moved')
  type(POP_OUT, 'moved')
  type(POP_OUT, 'moved, typed on')
  leave(MAIN_WINDOW_KEY)
  type(POP_OUT, 'moved, typed on more')
  expect(keptFile()).toMatchObject({ dirtyDraftContent: 'moved, typed on more' })
  expect(keptFile()).not.toHaveProperty('strandedDrafts')
})

it.each([
  ['main', typeOverClean, type],
  ['the tab window', type, typeOverClean]
])(
  'keeps both texts when a tab comes back and %s typed over a clean copy',
  async (_, inMain, inTab) => {
    showFileIn('g-1', 'g-2')
    inMain(MAIN_WINDOW_KEY, 'typed')
    inTab(POP_OUT, 'typed there')
    showFileIn('g-1')
    shares = { [MAIN_WINDOW_KEY]: { kind: 'all' }, [POP_OUT]: { kind: 'none' } }
    leave(POP_OUT)
    inMain(MAIN_WINDOW_KEY, 'typed here')
    await restartOrca()
    expect(keptFile()).toMatchObject({
      dirtyDraftContent: 'typed here',
      strandedDrafts: [{ dirtyDraftContent: 'typed there' }]
    })
  }
)

it('keeps both texts when two windows typed on apart from one, and the tab comes back', async () => {
  for (const typedInMain of ['T main', undefined]) {
    shares = { [MAIN_WINDOW_KEY]: groups('g-1'), [POP_OUT]: groups('g-2') }
    showFileIn('g-1', 'g-2')
    type(MAIN_WINDOW_KEY, 'T')
    type(POP_OUT, 'T')
    if (typedInMain) {
      type(MAIN_WINDOW_KEY, typedInMain)
    }
    type(POP_OUT, 'T there')
    showFileIn('g-1')
    shares = { [MAIN_WINDOW_KEY]: { kind: 'all' }, [POP_OUT]: { kind: 'none' } }
    leave(POP_OUT)
    await restartOrca()
    expect(keptFile()).toMatchObject({
      dirtyDraftContent: typedInMain ?? 'T',
      strandedDrafts: [{ dirtyDraftContent: 'T there' }]
    })
    // Main took both over, then saved.
    type(MAIN_WINDOW_KEY, 'T')
    saveOrDiscard(MAIN_WINDOW_KEY)
    expect(keptFile()).toBeUndefined()
  }
})

it('still keeps the text typed on elsewhere once the first window sends its own again', () => {
  showFileIn('g-1', 'g-2')
  type(MAIN_WINDOW_KEY, 'T')
  type(POP_OUT, 'T')
  type(POP_OUT, 'T there')
  const resent = { ...file, dirtyDraftContent: 'T', lastKnownDiskSignature: 'changed' }
  send(MAIN_WINDOW_KEY, { draftsSet: { [KEY]: resent } })
  showFileIn('g-1')
  shares = { [MAIN_WINDOW_KEY]: { kind: 'all' }, [POP_OUT]: { kind: 'none' } }
  leave(POP_OUT)
  expect(keptFile()).toMatchObject({
    dirtyDraftContent: 'T',
    strandedDrafts: [{ dirtyDraftContent: 'T there' }]
  })
})

it('makes no second copy of a text the new window took over after the old one typed on', () => {
  showFileIn('g-1', 'g-2')
  type(MAIN_WINDOW_KEY, 'T')
  type(POP_OUT, 'T')
  type(MAIN_WINDOW_KEY, 'T main')
  showFileIn('g-2')
  type(POP_OUT, 'T main')
  leave(MAIN_WINDOW_KEY)
  type(POP_OUT, 'T main 2')
  saveOrDiscard(POP_OUT)
  expect(keptFile()).toBeUndefined()
})

it('keeps the text of a tab that leaves before the one stored beside it was recovered', () => {
  const stored = { ...file, dirtyDraftContent: 'stored' }
  const typed = { ...file, dirtyDraftContent: 'typed', strandedDrafts: [stored] }
  showFileIn('g-1')
  send(MAIN_WINDOW_KEY, { draftsSet: { [KEY]: typed } })
  showFileIn('g-2')
  send(MAIN_WINDOW_KEY, {
    draftsRemove: [KEY],
    draftsSet: { [KEY]: { ...stored, startedHere: true } }
  })
  expect(keptFile()).toMatchObject({
    dirtyDraftContent: 'stored',
    strandedDrafts: [{ dirtyDraftContent: 'typed' }]
  })
  // The tab comes back with both, and its text then replaces the older one.
  showFileIn('g-1')
  send(MAIN_WINDOW_KEY, { draftsSet: { [KEY]: typed } })
  send(MAIN_WINDOW_KEY, { draftsSet: { [KEY]: { ...typed, dirtyDraftContent: 'typed on' } } })
  expect(keptFile()).toMatchObject({
    dirtyDraftContent: 'typed on',
    strandedDrafts: [{ dirtyDraftContent: 'stored' }]
  })
  expect(keptFile()?.strandedDrafts).toHaveLength(1)
})

it("does not take a saved session's older text over one a window stored before the first settle", async () => {
  type(POP_OUT, 'newer')
  await restartOrca()
  const stored = {
    ...getDefaultWorkspaceSession(),
    openFilesByWorktree: { [WS]: [{ ...file, dirtyDraftContent: 'older' }] }
  }
  for (const windowKey of [MAIN_WINDOW_KEY, POP_OUT]) {
    partitions.setHandoverSettled(ENV, true, {}, stored, windowKey)
  }
  expect(keptFile()).toMatchObject({ dirtyDraftContent: 'newer' })
  expect(keptFile()).not.toHaveProperty('strandedDrafts')
})

it('keeps the text of a window that closed when the file moves on to a third window', async () => {
  showFileIn('g-1', 'g-2')
  type(POP_OUT, 'typed there')
  typeOverClean(MAIN_WINDOW_KEY, 'typed here')
  // Its only tab goes back, and the window closes before it can tell main.
  showFileIn('g-1')
  shares = { [MAIN_WINDOW_KEY]: { kind: 'all' } }
  partitions.onWindowClosed(POP_OUT, () => undefined)
  const both = {
    dirtyDraftContent: 'typed here',
    strandedDrafts: [{ dirtyDraftContent: 'typed there' }]
  }
  expect(keptFile()).toMatchObject(both)

  showFileIn('g-2')
  shares = { [MAIN_WINDOW_KEY]: groups('g-1'), 'third-window': groups('g-2') }
  send('third-window', { draftsSet: { [KEY]: keptFile()! } })
  leave(MAIN_WINDOW_KEY)
  await restartOrca()
  expect(keptFile()).toMatchObject(both)
})

it("drops a text another window reopened from every waiting copy, but not from a tab's own", async () => {
  showFileIn('g-1', 'g-2')
  const waiting = { ...file, dirtyDraftContent: 'reopened' }
  const inTab = { ...file, dirtyDraftContent: 'in the tab', strandedDrafts: [waiting] }
  const reopen = (text: string) =>
    send(MAIN_WINDOW_KEY, {
      draftsRemove: [KEY],
      draftsEnded: [KEY],
      draftsRecovered: { [KEY]: [text] }
    })
  send(POP_OUT, { draftsSet: { [KEY]: inTab } })
  reopen('reopened')
  // Its page still lists the text when it next types.
  send(POP_OUT, { draftsSet: { [KEY]: { ...inTab, dirtyDraftContent: 'typed on' } } })
  await restartOrca()
  expect(keptFile()).toMatchObject({ dirtyDraftContent: 'typed on' })
  expect(keptFile()).not.toHaveProperty('strandedDrafts')

  type(POP_OUT, 'typed on')
  reopen('typed on')
  expect(keptText()).toBe('typed on')

  send(POP_OUT, { draftsSet: { [KEY]: { ...waiting, waiting: true } } })
  reopen('reopened')
  send(POP_OUT, { draftsSet: { [KEY]: { ...waiting, isPreview: true, waiting: true } } })
  await restartOrca()
  expect(keptFile()).toBeUndefined()
})

it('saves the removal of the last text also before any window settled on the server', async () => {
  type(MAIN_WINDOW_KEY, 'typed')
  await restartOrca()
  expect(keptText()).toBe('typed')
  saveOrDiscard(MAIN_WINDOW_KEY)
  await restartOrca()
  expect(keptText()).toBeUndefined()
})

it('keeps the newer text of a window that closes while another still holds an older one', async () => {
  showFileIn('g-1', 'g-2')
  let live = [MAIN_WINDOW_KEY, POP_OUT]
  partitions.dispose()
  await startOrca(() => live)
  type(MAIN_WINDOW_KEY, 'v1')
  type(POP_OUT, 'v2')
  for (const windowKey of [POP_OUT, MAIN_WINDOW_KEY]) {
    live = live.filter((key) => key !== windowKey)
    partitions.onWindowClosed(windowKey, () => undefined)
  }
  await restartOrca()
  expect(keptFile()).toMatchObject({
    dirtyDraftContent: 'v1',
    strandedDrafts: [{ dirtyDraftContent: 'v2' }]
  })
})

it.each([false, true])(
  'keeps both texts when windows close and none is known to be open any more (apart: %s)',
  async (typedOnApart) => {
    showFileIn('g-1', 'g-2')
    let live = [MAIN_WINDOW_KEY, POP_OUT]
    partitions.dispose()
    await startOrca(() => live)
    if (typedOnApart) {
      type(MAIN_WINDOW_KEY, 'T')
      type(POP_OUT, 'T')
    }
    type(MAIN_WINDOW_KEY, 'main text')
    type(POP_OUT, 'second text')
    live = []
    for (const windowKey of [POP_OUT, MAIN_WINDOW_KEY]) {
      partitions.onWindowClosed(windowKey, () => undefined)
    }
    await restartOrca()
    const texts = [keptFile(), ...(keptFile()?.strandedDrafts ?? [])]
    expect(texts.map((text) => text?.dirtyDraftContent).sort()).toEqual([
      'main text',
      'second text'
    ])
  }
)

it('keeps the text of a window that closes while a move, later undone, carries the same text', async () => {
  partitions.dispose()
  let isUndone = false
  partitions = new RemoteServerPureClientPartitions()
  partitions.initialize(profileDir, {
    getLiveWindowKeys: () => [MAIN_WINDOW_KEY],
    readMovedDrafts: () => (isUndone ? 'put-back' : null)
  })
  await partitions.ready()
  partitions.onPureClientActivated(ENV)
  showFileIn('g-2')
  type(POP_OUT, 'typed')
  partitions.overlay.stageMovedDrafts(ENV, {
    migrationId: 'move-1',
    drafts: { [WS]: [{ ...file, dirtyDraftContent: 'typed' }] },
    isMovedWorkspace: () => true
  })
  partitions.overlay.releaseClosedWindow(POP_OUT)
  isUndone = true
  expect(keptText()).toBe('typed')
})

it('makes no second copy when a window closes whose text another one has or typed on', () => {
  showFileIn('g-1', 'g-2')
  type(MAIN_WINDOW_KEY, 'T')
  type(POP_OUT, 'T')
  type(MAIN_WINDOW_KEY, 'T main')
  partitions.onWindowClosed(POP_OUT, () => undefined)
  type(MAIN_WINDOW_KEY, 'T main 2')
  expect(keptFile()).not.toHaveProperty('strandedDrafts')

  type(POP_OUT, 'T main 2')
  partitions.onWindowClosed(POP_OUT, () => undefined)
  saveOrDiscard(MAIN_WINDOW_KEY)
  expect(keptFile()).toBeUndefined()
})

it('stops leaving a reopened text out once the page let go of the file, and spares an open tab', async () => {
  showFileIn('g-1', 'g-2')
  const waiting = { ...file, dirtyDraftContent: 'abc', waiting: true as const }
  const reopen = () =>
    send(MAIN_WINDOW_KEY, {
      draftsRemove: [KEY],
      draftsEnded: [KEY],
      draftsRecovered: { [KEY]: ['abc'] }
    })
  send(POP_OUT, { draftsSet: { [KEY]: waiting } })
  reopen()
  type(POP_OUT, 'abc')
  await restartOrca()
  expect(keptText()).toBe('abc')

  send(POP_OUT, { draftsSet: { [KEY]: waiting } })
  reopen()
  expect(keptText()).toBeUndefined()
  saveOrDiscard(POP_OUT)
  send(POP_OUT, { draftsSet: { [KEY]: waiting } })
  await restartOrca()
  expect(keptText()).toBe('abc')
})

it('stops leaving a reopened text out once its window closed: one opened later typed it anew', async () => {
  showFileIn('g-1', 'g-2')
  const waiting = { ...file, dirtyDraftContent: 'abc', waiting: true as const }
  send(POP_OUT, { draftsSet: { [KEY]: waiting } })
  send(MAIN_WINDOW_KEY, {
    draftsRemove: [KEY],
    draftsEnded: [KEY],
    draftsRecovered: { [KEY]: ['abc'] }
  })
  expect(keptText()).toBeUndefined()
  partitions.onWindowClosed(POP_OUT, () => undefined)
  send(POP_OUT, { draftsSet: { [KEY]: waiting } })
  await restartOrca()
  expect(keptText()).toBe('abc')
})

it.each(['before', 'after'])(
  'keeps the other window’s text if the core exits %s writing a removal',
  async (when) => {
    partitions.overlay.setDesktopRun('run')
    showFileIn('g-1', 'g-2')
    type(POP_OUT, 'typed there')
    partitions.onWindowClosed(POP_OUT, () => undefined)
    await partitions.overlay.afterPatch()
    const disk = () =>
      readFileSync(join(profileDir, REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME), 'utf8')
    let resume!: () => void
    let crash = true
    const save = queueOverlayChanges(
      async (_id, patch) => {
        if (crash) {
          crash = false
          if (when === 'after' && patch.draftsRemove) {
            send(MAIN_WINDOW_KEY, patch)
            await partitions.overlay.afterPatch()
          }
          partitions.dispose()
          await startOrca(() => [MAIN_WINDOW_KEY], 'run')
          resume()
          throw new Error('core exited before reply')
        }
        send(MAIN_WINDOW_KEY, patch)
        await partitions.overlay.afterPatch()
      },
      (ready) => {
        resume = ready
      }
    )

    await save(ENV, {
      draftsSet: { [KEY]: { ...file, dirtyDraftContent: 'typed here', startedHere: true } }
    })
    expect(disk()).toContain('typed here')
    crash = true
    await save(ENV, { draftsRemove: [KEY], draftsEnded: [KEY] })
    expect(disk()).not.toContain('typed here')
    expect(disk()).toContain('typed there')
  }
)

it('keeps the last unsent text on both sides of a handoff after a write fails', async () => {
  showFileIn('g-2')
  partitions.overlay.setDesktopRun('run')
  let refuse = true
  const save = queueOverlayChanges(
    async (_, patch) => {
      if (refuse) {
        refuse = false
        throw new Error('disk full')
      }
      send(MAIN_WINDOW_KEY, patch)
      await partitions.overlay.afterPatch()
    },
    () => {}
  )
  const edit = (text: string) =>
    save(ENV, {
      draftsSet: { [KEY]: { ...file, dirtyDraftContent: text, startedHere: true } }
    })
  await expect(edit('first')).rejects.toThrow('disk full')
  await Promise.all([
    edit('more'),
    edit('moved'),
    save(ENV, { draftsRemove: [KEY] }),
    edit('new'),
    edit('newer')
  ])
  await restartOrca()
  expect(keptFile()).toMatchObject({
    dirtyDraftContent: 'newer',
    strandedDrafts: [{ dirtyDraftContent: 'moved' }]
  })
})
