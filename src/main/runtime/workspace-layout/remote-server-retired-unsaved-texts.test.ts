// What happens to a paired server's stored unsaved texts when its connection is retired.
import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import { pureClientDraftTabKey } from '#shared/workspace-session/pure-client-desktop-overlay'
import { unsavedDraftFiles } from '#shared/workspace-session/repeated-editor-files'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import { registerSessionHandlers } from '../../ipc/session'
import { REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME } from './remote-server-desktop-overlay-store'
import { RemoteServerLayoutManager } from './remote-server-layout-client'
import { attachStatusFeed, claimedTabWindow } from './remote-server-retired.test-fixture'
import { forgetServersExcept } from './remote-server-removed-servers'

const ENV = 'env-retired'
const WS = 'repo::/ws'
const FILE = '/ws/a.txt'

let profileDir: string
let layouts: RemoteServerLayoutManager
let connection: ReturnType<typeof attachStatusFeed>
let saved: WorkspaceSessionState
let windows: string[]
let relayedHostIds: ExecutionHostId[]
let relayedSessions: Partial<Record<ExecutionHostId, WorkspaceSessionState>>
let flushSessions: () => Promise<void>

async function launch(whileLoading?: () => void): Promise<void> {
  layouts = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
  connection = attachStatusFeed(layouts, ENV)
  layouts.partitions.initialize(profileDir, {
    getLiveWindowKeys: () => windows,
    readStoredSession: (hostId) => relayedSessions[hostId] ?? saved,
    listSavedSessionHostIds: () => relayedHostIds,
    flushStoredSessions: () => flushSessions(),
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

const draft = (text: string, filePath = FILE) => ({
  [pureClientDraftTabKey(WS, filePath)]: {
    filePath,
    relativePath: filePath.slice('/ws/'.length),
    worktreeId: WS,
    language: 'plaintext',
    dirtyDraftContent: text
  }
})

const settle = (tabs: PublishedWorkspaceLayout['tabs'] = []): boolean =>
  layouts.partitions.setHandoverSettled(
    ENV,
    true,
    { [WS]: { worktreeId: WS, groups: [], tabs, editorFiles: [], browserTabs: [] } },
    saved
  )

async function restart(): Promise<void> {
  layouts.partitions.dispose()
  await launch()
}

/** To an older Orca, with a tab that cannot be handed back. */
const downgrade = (): void => {
  settle([
    {
      id: 'future',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a tab kind only a newer server knows.
      kind: 'future-kind' as PublishedWorkspaceLayout['tabs'][number]['kind'],
      entityId: 'future',
      executionHostId: 'local',
      createdAt: 1,
      customTitle: null,
      color: null
    }
  ])
  layouts.partitions.onPureClientDowngraded(ENV)
}

/** The handlers a window's saves reach. */
function sessionHandlers(): Map<string, (...args: never[]) => unknown> {
  const handlers = new Map<string, (...args: never[]) => unknown>()
  const write = (next: Partial<WorkspaceSessionState>): void => {
    saved = { ...saved, ...next }
  }
  registerSessionHandlers(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the store parts a window's save reaches.
    {
      getWorkspaceSession: () => saved,
      getSshTargets: () => [],
      getDesktopRelayVersion: () => 0,
      parts: { sessionSnapshots: { setWorkspaceSession: write, patchWorkspaceSession: write } }
    } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime parts a window's save reaches.
    {
      parts: { layout: { remoteServerLayouts: layouts }, window: { windowOwnership: undefined } }
    } as never,
    { handle: (name, handler) => void handlers.set(name, handler) }
  )
  return handlers
}

beforeEach(async () => {
  profileDir = mkdtempSync(join(tmpdir(), 'orca-retired-texts-'))
  saved = getDefaultWorkspaceSession()
  windows = ['main']
  relayedHostIds = []
  relayedSessions = {}
  flushSessions = () => Promise.resolve()
  await launch()
  layouts.partitions.onPureClientActivated(ENV)
  settle()
})

afterEach(() => {
  layouts.partitions.dispose()
  rmSync(profileDir, { recursive: true, force: true })
})

it('keeps a popped-out group and its text across a layout commit while pairing again', () => {
  const afterCommit = claimedTabWindow(layouts, toRuntimeExecutionHostId(ENV), WS, saved)
  windows.push('w2')
  layouts.partitions.setHandoverSettled(ENV, true, null, saved, 'w2')
  connection(1, false).dispose()
  expect(afterCommit()).toEqual(['w2'])
  layouts.partitions.applyDesktopOverlayPatch(ENV, 'w2', { draftsSet: draft('typed in gap') })
  expect(storedTexts()).toEqual(['typed in gap'])
})

describe.each([
  ['pairing the same server again', 2],
  ['Disconnect and then Connect', 1]
])('over %s', (_, nextRevision) => {
  const reconnect = (): void => {
    connection(1, nextRevision === 1).dispose()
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

it('keeps the text over a Connect that fails between two disconnects', () => {
  layouts.partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsSet: draft('typed') })
  connection(1).dispose()
  layouts.partitions.onPureClientActivated(ENV)
  connection(1).dispose()
  expect(storedTexts()).toEqual(['typed'])
})

it('offers a text whose workspace the first list after Connect left out and the next has without the tab', () => {
  layouts.partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsSet: draft('typed') })
  connection(1).dispose()
  layouts.partitions.onPureClientActivated(ENV)
  layouts.partitions.setHandoverSettled(ENV, true, {}, saved)
  settle()
  const files = layouts.partitions.readDesktopOverlay(ENV)?.openFilesWithDrafts?.[WS]
  // The mark by which windows recover a text no tab shows.
  expect(files).toMatchObject([{ dirtyDraftContent: 'typed', fromProjectMove: true }])
})

it('keeps a new text in a workspace removed here and made anew while disconnected', () => {
  const layout = { worktreeId: WS, groups: [], tabs: [], editorFiles: [], browserTabs: [] }
  layouts.partitions.applyDesktopOverlayPatch(
    ENV,
    'main',
    { workspacesRemoved: [WS] },
    { layoutOf: () => layout }
  )
  connection(1).dispose()
  layouts.partitions.onPureClientActivated(ENV)
  settle()
  layouts.partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsSet: draft('new') })
  layouts.partitions.applyDesktopOverlayPatch(ENV, 'main', {
    draftsRemove: Object.keys(draft('new')),
    workspacesGone: [WS]
  })
  expect(storedTexts()).toEqual(['new'])
})

describe('on a server that went back to an older Orca, whose tabs could not be handed back', () => {
  const saveToSession = (...drafts: ReturnType<typeof draft>[]): void => {
    saved = {
      ...saved,
      unifiedTabs: { [WS]: [] },
      openFilesByWorktree: { [WS]: drafts.flatMap((files) => Object.values(files)) }
    }
  }
  const saveFromWindow = (
    windowKey: string,
    ...drafts: ReturnType<typeof draft>[]
  ): Promise<void> => {
    saveToSession(...drafts)
    return layouts.partitions.overlay.noteSavedSession(ENV, windowKey, true)
  }
  const unsavedFiles = (): Promise<string[]> => layouts.partitions.overlay.listUnsavedFiles(ENV)

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    layouts.partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsSet: draft('typed before') })
  })
  afterEach(() => vi.restoreAllMocks())

  it.each([
    ['Disconnect', () => connection(1).dispose()],
    [
      'pairing again and then a renewed pairing',
      () => {
        connection(1, false).dispose()
        connection(2).activate()
        connection(2, false).dispose()
        connection(3).activate()
      }
    ]
  ])('keeps the texts typed since over %s', async (_, retire) => {
    downgrade()
    await saveFromWindow('main', draft('typed since'), draft('other file', '/ws/b.txt'))
    expect(await unsavedFiles()).toHaveLength(2)
    retire()
    expect(storedTexts()).toEqual(['typed since', 'other file'])
    expect(await unsavedFiles()).toHaveLength(2)

    await restart()
    expect(storedTexts()).toEqual(['typed since', 'other file'])
  })

  it('keeps the text over a Disconnect before any window saved', async () => {
    downgrade()
    connection(1).dispose()
    expect(storedTexts()).toEqual(['typed before'])
    await restart()
    expect(storedTexts()).toEqual(['typed before'])
  })

  it('keeps what the main window typed between two such downgrades when another window saves first', async () => {
    windows = ['main', 'w2']
    const settleSecond = () => layouts.partitions.setHandoverSettled(ENV, true, null, saved, 'w2')
    settleSecond()
    downgrade()
    await saveFromWindow('main', draft('B'))
    layouts.partitions.onPureClientActivated(ENV)
    settle()
    settleSecond()
    layouts.partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsSet: draft('C') })
    downgrade()
    await saveFromWindow('w2', draft('B'))
    await restart()
    expect(storedTexts()).toContain('C')
  })

  it.each([
    ['at once', restart],
    [
      'and the server is reached first',
      async () => {
        await restart()
        layouts.partitions.onPureClientDowngraded(ENV)
        await saveFromWindow('main', draft('typed later'))
        await restart()
      }
    ]
  ])('reads the text typed since after a restart, %s', async (when, again) => {
    downgrade()
    await saveFromWindow('main', draft('typed since'), draft('other file', '/ws/b.txt'))
    await again()
    const texts = when === 'at once' ? ['typed since', 'other file'] : ['typed later']
    expect(storedTexts()).toEqual(texts)

    // The next save goes to the overlay, and to the session once the server is reached.
    layouts.partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsSet: draft('typed on') })
    expect(storedTexts()).toContain('typed on')
    layouts.partitions.onPureClientDowngraded(ENV)
    await saveFromWindow('main', draft('typed last'))
    await restart()
    expect(storedTexts()).toEqual(['typed last'])
  })

  it('brings back no text discarded since after a restart', async () => {
    downgrade()
    await saveFromWindow('main')
    await restart()
    expect(storedTexts()).toEqual([])
  })

  it('keeps the texts typed since when the restarted Orca disconnects before it reached the server', async () => {
    downgrade()
    await saveFromWindow('main', draft('typed since'), draft('other file', '/ws/b.txt'))
    await restart()
    expect(storedTexts()).toEqual(['typed since', 'other file'])
    connection(1).dispose()
    expect(storedTexts()).toEqual(['typed since', 'other file'])
    await restart()
    expect(storedTexts()).toEqual(['typed since', 'other file'])
  })

  it('keeps a text a move hands over until the window has read it', async () => {
    downgrade()
    layouts.partitions.overlay.addCommittedMoveDrafts(ENV, {
      migrationId: 'move',
      drafts: { [WS]: Object.values(draft('moved')) },
      hiddenFromWindows: true
    })
    await saveFromWindow('main', draft('moved'))
    await saveFromWindow('main')
    await restart()
    expect(storedTexts()).toEqual(['moved'])
  })

  it('reads the text typed since when the server is updated again', async () => {
    downgrade()
    await saveFromWindow('main', draft('typed since'))
    layouts.partitions.onPureClientActivated(ENV)
    settle()
    expect(storedTexts()).toEqual(['typed since'])
  })

  describe('with a second window', () => {
    const other = (text: string) => draft(text, '/ws/b.txt')
    beforeEach(() => {
      windows = ['main', 'w2']
      layouts.partitions.setHandoverSettled(ENV, true, null, saved, 'w2')
      layouts.partitions.applyDesktopOverlayPatch(ENV, 'w2', { draftsSet: other('in w2') })
      downgrade()
    })

    it.each([
      ['a restart', () => {}],
      ['Disconnect', () => connection(1).dispose()]
    ])('keeps its text over %s when it has not saved since', async (_, leave) => {
      await saveFromWindow('main', draft('typed since'))
      expect(await unsavedFiles()).toHaveLength(2)
      leave()
      await restart()
      expect(storedTexts().toSorted()).toEqual(['in w2', 'typed since'])
    })

    it('keeps its newest text when the main window then saves without it and that save misses the disk', async () => {
      await saveFromWindow('w2', other('since in w2'))
      layouts.partitions.overlay.flushOrThrow()
      flushSessions = () => Promise.reject(new Error('disk full'))
      await saveFromWindow('main', draft('typed since'))
      await restart()
      expect(storedTexts()).toContain('since in w2')
    })

    it('keeps what it typed since when the main window, with no file open there, never saves', async () => {
      await saveFromWindow('w2', other('since in w2'), draft('new in w2', '/ws/c.txt'))
      await restart()
      expect(storedTexts().toSorted()).toEqual(['new in w2', 'since in w2', 'typed before'])
    })

    it('keeps only its newer text once the session holds that', async () => {
      await saveFromWindow('main', draft('typed since'))
      await saveFromWindow('w2', draft('typed since'), other('since in w2'))
      await restart()
      expect(storedTexts().toSorted()).toEqual(['since in w2', 'typed since'])
    })

    it('keeps its text beside what the main window typed in that file after it closed', async () => {
      await saveFromWindow('main', draft('typed since'))
      windows = ['main']
      layouts.onWindowClosed('w2')
      await saveFromWindow('main', other('since in main'))
      await restart()
      expect(storedTexts()).toEqual(['since in main', 'in w2'])
    })
  })

  it('lets the older text go only for a save that carries the open files', async () => {
    downgrade()
    const patch = (save: Partial<WorkspaceSessionState>): unknown => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler arguments as the preload sends them.
      const args = [{}, save, toRuntimeExecutionHostId(ENV)] as never[]
      return sessionHandlers().get('session:patch')!(...args)
    }
    const keptTexts = () => layouts.partitions.overlay.getMerged(ENV)?.openFilesWithDrafts
    await patch({ unifiedTabs: { [WS]: [] } })
    // Were the text to go, it would go once this turn is over.
    await new Promise(setImmediate)
    expect(keptTexts()).toMatchObject({ [WS]: [{ dirtyDraftContent: 'typed before' }] })

    await patch({ openFilesByWorktree: { [WS]: Object.values(draft('typed since')) } })
    await vi.waitFor(() => expect(keptTexts()).toBeUndefined())
    await restart()
    expect(storedTexts()).toEqual(['typed since'])
  })

  it('keeps the older text while the saved session is not on disk', async () => {
    downgrade()
    flushSessions = () => Promise.reject(new Error('disk full'))
    const onDisk = saved
    await saveFromWindow('main', draft('typed since'))
    saved = onDisk
    await restart()
    expect(storedTexts()).toEqual(['typed before'])
  })

  it('counts no text that was discarded since', async () => {
    downgrade()
    await saveFromWindow('main')
    expect(await unsavedFiles()).toEqual([])
  })

  it('keeps a text no window of this run took over beside the newer one', async () => {
    await restart()
    downgrade()
    saveToSession(draft('typed since'))
    connection(1).dispose()
    expect(storedTexts()).toEqual(['typed since', 'typed before'])
  })
})

describe('on a server that went back to an older Orca while the file with its texts was unreadable', () => {
  const file = (): string => join(profileDir, REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME)
  /** Reading a folder fails with another error than a missing file, on every platform. */
  const lock = (): void => {
    renameSync(file(), `${file()}.held`)
    mkdirSync(file())
  }
  const unlock = (): void => {
    rmdirSync(file())
    renameSync(`${file()}.held`, file())
  }
  const save = (...drafts: ReturnType<typeof draft>[]): Promise<void> => {
    saved = {
      ...saved,
      unifiedTabs: { [WS]: [] },
      openFilesByWorktree: { [WS]: drafts.flatMap((files) => Object.values(files)) }
    }
    return layouts.partitions.overlay.noteSavedSession(ENV, 'main', true)
  }
  const readAgain = (): Promise<void> => vi.waitFor(() => layouts.partitions.overlay.flushOrThrow())

  beforeEach(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    layouts.partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsSet: draft('typed before') })
    layouts.partitions.dispose()
    lock()
    await launch()
  })
  afterEach(() => vi.restoreAllMocks())

  /** Both are what a quit leaves: the file itself aside, or what this run held beside it. */
  const readableAside = (): void => {
    const aside = readdirSync(profileDir).find((name) => name.endsWith('.unreadable'))
    rmdirSync(join(profileDir, aside!))
    renameSync(`${file()}.held`, join(profileDir, aside!))
  }
  const readableInPlace = (): void => {
    renameSync(file(), `${file()}.run.unsaved`)
    renameSync(`${file()}.held`, file())
  }
  const readableBeside = (): void => {
    renameSync(file(), `${file()}.x.unsaved`)
    renameSync(`${file()}.held`, `${file()}.c.unreadable`)
  }
  /** Now, after another start, and once the server is updated. */
  const expectOffered = async (...texts: string[]): Promise<void> => {
    expect(storedTexts()).toEqual(texts)
    await restart()
    expect(storedTexts()).toEqual(texts)
    layouts.partitions.onPureClientActivated(ENV)
    settle()
    expect(storedTexts()).toEqual(texts)
    await restart()
    expect(storedTexts()).toEqual(texts)
  }
  const typed = 'typed since'
  describe.each(['handed back', 'kept in their file'])('with its tabs %s', (tabs) => {
    it.each([
      ['is read while Orca runs', [unlock, readAgain], []],
      ['is read only at quit', [unlock], []],
      ['is read after typing went on', [() => save(draft(typed)), unlock, readAgain], [typed]],
      ['is read before typing went on', [unlock, readAgain, () => save(draft(typed))], [typed]],
      ['is read at quit after typing went on', [() => save(draft(typed)), unlock], [typed]],
      ['was set aside at quit', [() => save(draft(typed))], [typed], readableAside],
      ['was locked over the quit', [() => save(draft(typed))], [typed], readableInPlace],
      ['was set aside by an earlier quit', [() => save(draft(typed))], [typed], readableBeside]
    ])('offers its texts at the next start when it %s', async (_, steps, since, afterQuit?) => {
      if (tabs === 'handed back') {
        layouts.partitions.onPureClientDowngraded(ENV)
      } else {
        downgrade()
      }
      for (const step of steps) {
        await step()
      }
      layouts.partitions.dispose()
      afterQuit?.()
      await launch()
      await expectOffered(...since, 'typed before')
    })
  })
  it('keeps a text typed before it went back, also when no window saves again', async () => {
    settle()
    layouts.partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsSet: draft(typed) })
    layouts.partitions.onPureClientDowngraded(ENV)
    unlock()
    await restart()
    await expectOffered(typed, 'typed before')
  })

  it.each(['session:set', 'session:patch'])(
    'keeps the texts read after the window started when it saves through %s',
    async (channel) => {
      settle()
      unlock()
      await readAgain()
      layouts.partitions.onPureClientDowngraded(ENV)
      const next = {
        ...saved,
        unifiedTabs: { [WS]: [] },
        openFilesByWorktree: { [WS]: Object.values(draft(typed)) }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler arguments as the preload sends them.
      await sessionHandlers().get(channel)!(
        ...([{}, next, toRuntimeExecutionHostId(ENV)] as never[])
      )
      await restart()
      await expectOffered(typed, 'typed before')
    }
  )

  it('keeps the newest text over several starts that could not read the file', async () => {
    /** What this run held goes beside the file, which stays unreadable. */
    const restartLocked = async (copy: string): Promise<void> => {
      layouts.partitions.dispose()
      const aside = readdirSync(profileDir).find((name) => name.endsWith('.unreadable'))
      if (aside) {
        rmdirSync(join(profileDir, aside))
        renameSync(file(), `${file()}.${copy}.unsaved`)
        mkdirSync(file())
      }
      await launch()
    }
    const update = (): void => {
      layouts.partitions.onPureClientActivated(ENV)
      settle()
    }
    await save(draft('A'))
    await restartLocked('1')
    update()
    downgrade()
    await save(draft('A'))
    await restartLocked('2')
    update()
    layouts.partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsSet: draft('C') })
    unlock()
    await restart()
    update()
    await restart()
    expect(storedTexts()).toEqual(expect.arrayContaining(['typed before', 'A', 'C']))
  })

  it('deletes the unread texts of a removed server', async () => {
    downgrade()
    layouts.partitions.onEnvironmentRemoved(ENV)
    unlock()
    await restart()
    expect(storedTexts()).toEqual([])
  })

  it('brings back no text discarded after the server was updated', async () => {
    downgrade()
    await save(draft(typed))
    layouts.partitions.onPureClientActivated(ENV)
    settle()
    layouts.partitions.applyDesktopOverlayPatch(ENV, 'main', {
      draftsRemove: Object.keys(draft(typed))
    })
    unlock()
    await restart()
    await expectOffered('typed before')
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

it.each([
  [
    'kept over a Disconnect',
    async () => {
      layouts.partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsSet: draft('kept') })
      await restart()
      connection(1).dispose()
      layouts.partitions.onPureClientActivated(ENV)
      settle()
    }
  ],
  [
    'a move handed over',
    () =>
      layouts.partitions.overlay.addCommittedMoveDrafts(ENV, {
        migrationId: 'move',
        drafts: { [WS]: Object.values(draft('kept')) },
        hiddenFromWindows: true
      })
  ]
])('keeps a text %s when the server goes back and the window saves without it', async (_, keep) => {
  await keep()
  layouts.partitions.onPureClientDowngraded(ENV)
  saved = { ...saved, unifiedTabs: { [WS]: [] }, openFilesByWorktree: { [WS]: [] } }
  await layouts.partitions.overlay.noteSavedSession(ENV, 'main', true)
  await restart()
  expect(storedTexts()).toEqual(['kept'])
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
    await layouts.partitions.overlay.noteSavedSession(ENV, 'main', true)
  }
  layouts.partitions.onPureClientActivated(ENV)
  settle()
  expect(storedTexts()).toEqual([])
})

it.each(['session:set', 'session:patch'])(
  'forgets a kept text that a window saved and discarded through %s',
  async (channel) => {
    const typed = Object.values(draft('typed'))[0]!
    layouts.partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsSet: draft('typed') })
    await restart()
    connection(1).dispose()
    const handlers = sessionHandlers()
    for (const files of [[typed], []]) {
      const next = { ...saved, unifiedTabs: { [WS]: [] }, openFilesByWorktree: { [WS]: files } }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler arguments as the preload sends them.
      await handlers.get(channel)!(...([{}, next, toRuntimeExecutionHostId(ENV)] as never[]))
    }
    layouts.partitions.onPureClientActivated(ENV)
    settle()
    expect(storedTexts()).toEqual([])
  }
)

it.each([
  ['main', 'w2'],
  ['w2', 'main']
])('keeps only the newer text when %s had it first and %s typed on', (first, second) => {
  windows = ['main', 'w2']
  for (const [windowKey, text] of [
    [first, 'a'],
    [second, 'a'],
    [second, 'ab']
  ] as const) {
    layouts.partitions.applyDesktopOverlayPatch(ENV, windowKey, { draftsSet: draft(text) })
  }
  connection(1).dispose()
  expect(storedTexts()).toEqual(['ab'])
})

describe('a text only a second window shows', () => {
  const closeSecondWindow = (): void => {
    windows = ['main']
    layouts.onWindowClosed('w2')
  }
  const save = (windowKey: string, ...drafts: ReturnType<typeof draft>[]): void => {
    const files = drafts.flatMap((texts) => Object.values(texts))
    saved = { ...saved, unifiedTabs: { [WS]: [] }, openFilesByWorktree: { [WS]: files } }
    layouts.partitions.overlay.noteSavedSession(ENV, windowKey, true)
  }

  beforeEach(() => {
    windows = ['main', 'w2']
    layouts.partitions.setHandoverSettled(ENV, true, null, saved, 'w2')
    layouts.partitions.applyDesktopOverlayPatch(ENV, 'w2', { draftsSet: draft('typed') })
    connection(1).dispose()
  })

  it.each([
    ['closes before the main window saves', [closeSecondWindow, () => save('main')]],
    ['closes after the main window saved', [() => save('main'), closeSecondWindow]],
    [
      'saves it before the main window saves',
      [() => save('w2', draft('typed')), closeSecondWindow, () => save('main')]
    ],
    [
      'saves it after the main window saved',
      [() => save('main'), () => save('w2', draft('typed')), closeSecondWindow]
    ]
  ])('is offered once when that window %s', async (_, steps) => {
    steps.forEach((step) => step())
    await restart()
    expect(storedTexts()).toEqual(['typed'])

    layouts.partitions.onPureClientActivated(ENV)
    settle()
    expect(storedTexts()).toEqual(['typed'])
    await restart()
    expect(storedTexts()).toEqual(['typed'])
  })

  it('does not come back once the main window took it over and discarded it', async () => {
    closeSecondWindow()
    save('main')
    await restart()
    save('main', draft('typed'))
    save('main')
    await restart()
    expect(storedTexts()).toEqual([])
  })
})

const waitingDraft = (text: string, filePath?: string) =>
  Object.fromEntries(
    Object.entries(draft(text, filePath)).map(([key, file]) => [
      key,
      { ...file, waiting: true as const }
    ])
  )

it('keeps the texts a window holds but shows in no tab, over two disconnects', () => {
  for (const [text, filePath] of [
    ['first', '/ws/a.txt'],
    ['second', '/ws/b.txt']
  ] as const) {
    layouts.partitions.applyDesktopOverlayPatch(ENV, 'main', {
      draftsSet: waitingDraft(text, filePath)
    })
    connection(1).dispose()
    saved = { ...saved, unifiedTabs: { [WS]: [] }, openFilesByWorktree: { [WS]: [] } }
    layouts.partitions.onPureClientActivated(ENV)
    settle()
  }
  expect(storedTexts().toSorted()).toEqual(['first', 'second'])
})

it('does not bring back an old text the frozen saved session still holds', () => {
  saved = { ...saved, openFilesByWorktree: { [WS]: Object.values(draft('old')) } }
  connection(1).dispose()
  expect(storedTexts()).toEqual([])
})

it('keeps the text when the connection is retired while the files still load', async () => {
  layouts.partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsSet: draft('typed') })
  layouts.partitions.dispose()
  await launch(() => connection(1).dispose())
  // Frozen, so windows go on saving to the overlay that holds the text.
  expect(layouts.partitions.isRuntimePartitionFrozen(toRuntimeExecutionHostId(ENV))).toBe(true)
  expect(storedTexts()).toEqual(['typed'])
})

it('does not count a discarded text the frozen saved session still holds', async () => {
  saved = { ...saved, openFilesByWorktree: { [WS]: Object.values(draft('old')) } }
  expect(await layouts.partitions.overlay.listUnsavedFiles(ENV)).toEqual([])
})

it("counts the files of the machine's own WSL hosts, and of no other machine's", async () => {
  relayedHostIds = [
    'runtime:relayed-wsl%3Aenv-retired%3Awsl%253AUbuntu',
    'runtime:relayed-wsl%3Aenv-other%3Awsl%253AUbuntu'
  ]
  relayedSessions = Object.fromEntries(
    relayedHostIds.map((hostId, index) => [
      hostId,
      {
        ...saved,
        openFilesByWorktree: { [`wsl-${index}::/w`]: Object.values(draft('typed in WSL')) }
      }
    ])
  )
  const storedOnly = 'relayed-wsl:env-retired:wsl%3ADebian'
  layouts.partitions.onPureClientActivated(storedOnly)
  layouts.partitions.setHandoverSettled(storedOnly, true, {}, saved)
  layouts.partitions.applyDesktopOverlayPatch(storedOnly, 'main', { draftsSet: draft('typed') })
  expect((await layouts.partitions.overlay.listUnsavedFiles(ENV)).sort()).toEqual([
    pureClientDraftTabKey(WS, FILE),
    pureClientDraftTabKey('wsl-0::/w', FILE)
  ])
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
