// What happens to a paired server's stored unsaved texts when its connection is retired.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { RuntimeHostStatusOwner } from '../../../shared/remote-runtime/host-status/runtime-host-status-owner'
import { getDefaultWorkspaceSession } from '../../../shared/orca-profiles/constants'
import { pureClientDraftTabKey } from '../../../shared/workspace-session/pure-client-desktop-overlay'
import { unsavedDraftFiles } from '../../../shared/workspace-session/repeated-editor-files'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { registerSessionHandlers } from '../../ipc/session'
import { RemoteServerLayoutManager } from './remote-server-layout-client'
import { forgetServersExcept } from './remote-server-removed-servers'

const ENV = 'env-retired'
const WS = 'repo::/ws'
const FILE = '/ws/a.txt'

let profileDir: string
let layouts: RemoteServerLayoutManager
let saved: WorkspaceSessionState
let windows: string[]
let relayedHostIds: ExecutionHostId[]
let relayedSessions: Partial<Record<ExecutionHostId, WorkspaceSessionState>>

async function launch(whileLoading?: () => void): Promise<void> {
  layouts = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
  layouts.partitions.initialize(profileDir, {
    getLiveWindowKeys: () => windows,
    readStoredSession: (hostId) => relayedSessions[hostId] ?? saved,
    listSavedSessionHostIds: () => relayedHostIds,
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
  relayedHostIds = []
  relayedSessions = {}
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

it('keeps the text over a Connect that fails between two disconnects', () => {
  layouts.partitions.applyDesktopOverlayPatch(ENV, 'main', { draftsSet: draft('typed') })
  connection(1).dispose()
  layouts.partitions.onPureClientActivated(ENV)
  connection(1).dispose()
  expect(storedTexts()).toEqual(['typed'])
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
        connection(1).dispose()
        connection(2).activate()
        connection(2).dispose()
        connection(3).activate()
      }
    ]
  ])('keeps the texts typed since over %s', async (_, retire) => {
    downgrade()
    saveToSession(draft('typed since'), draft('other file', '/ws/b.txt'))
    expect(await unsavedFiles()).toHaveLength(2)
    retire()
    expect(storedTexts()).toEqual(['typed since', 'other file'])
    expect(await unsavedFiles()).toHaveLength(2)

    await restart()
    expect(storedTexts()).toEqual(['typed since', 'other file'])
  })

  it('counts no text that was discarded since', async () => {
    downgrade()
    saveToSession()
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
    layouts.partitions.overlay.noteSavedSession(ENV, 'main')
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
      { remoteServerLayouts: layouts } as never,
      { handle: (name, handler) => void handlers.set(name, handler) }
    )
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
    layouts.partitions.overlay.noteSavedSession(ENV, windowKey)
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
