import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  projectIdentityOf,
  workspaceIdentityOf,
  type WindowClaim,
  type WindowWorkspaceRef
} from '../../../shared/window-ownership/window-claims'
import { persisted, wt } from '../../../shared/window-ownership/window-ownership.test-fixture'
import {
  build,
  testContext,
  WS
} from '../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import { applyLayoutCommand } from '../../../shared/workspace-layout/workspace-layout-commands'
import type { WorkspaceLayoutModel } from '../../../shared/workspace-layout/workspace-layout-model'
import '../../../shared/workspace-layout/persistence/workspace-layout-save'
import { loadWorkspaceLayoutWithoutReport } from '#shared/workspace-layout/persistence/workspace-layout-load'
import {
  addWorkspace,
  emptySession
} from '#shared/workspace-layout/persistence/workspace-layout-session.test-fixture'
import type { ReportedEditorFile } from '#shared/workspace-layout/workspace-layout-reported-view'
import type { PersistedOpenFile } from '#shared/workspace-session/workspace-session-state-types'
import {
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { splitWorkspaceLayoutPort } from './runtime-split-workspace-layout'
import { WindowOwnershipService } from './window-ownership'
import type { WindowOwnershipPorts } from './window-ownership-ports'

const HOST = LOCAL_EXECUTION_HOST_ID
const WS_ID = workspaceIdentityOf(HOST, WS)
const REPO = WS.split('::')[0]!

type Observation = {
  readonly at: string
  readonly ownerOfB: string
  readonly groups: number
  readonly holderOfB: string | undefined
}

/** Fake windows and PTY holders around the real service and real layout commands (the layout port). */
function harness(
  options: {
    readySucceeds?: boolean
    heldInput?: Record<string, string>
    /** A holder move fails (its window is gone), so the ownership commit fails inside the write. */
    ptyMoveFails?: boolean
    /** Commands after the three terminal tabs a, b and c. */
    more?: (model: WorkspaceLayoutModel) => Parameters<typeof build>[1]
    extraRows?: readonly ReturnType<typeof wt>[]
    isBotHomeTab?: WindowOwnershipPorts['catalog']['isBotHomeTab']
    isArchived?: () => boolean
    readWorkspaceTabOverview?: WindowOwnershipPorts['layout']['readWorkspaceTabOverview']
    /** The unsaved editors each window reports; a window with no entry has not reported. */
    reportedByWindow?: Map<string, Readonly<Record<string, ReportedEditorFile>>>
  } = {}
) {
  const context = testContext()
  const built = build(context, [
    { type: 'createTerminalTab', workspace: WS },
    { type: 'createTerminalTab', workspace: WS },
    { type: 'createTerminalTab', workspace: WS }
  ])
  const [a, b, c] = [0, 1, 2].map((index) => built.results[index]!.tabId!)
  if (!a || !b || !c) {
    throw new Error('expected three terminal tabs')
  }
  const extra = options.more ? build(context, options.more(built.model), built.model) : undefined
  let model: WorkspaceLayoutModel = extra?.model ?? built.model
  /** The layout a write is committing; the oracle sees it, the service's reads still see `model`. */
  let writing: WorkspaceLayoutModel | null = null
  const live = new Set<string>([MAIN_WINDOW_KEY])
  const holders = new Map<string, string>()
  const held: { ptyId: string; to: string; text?: string }[] = []
  const releases: { windowKey: string; tabIds?: readonly string[] }[] = []
  const observations: Observation[] = []
  const destroyed: string[] = []
  const closed: string[] = []
  const focused: string[] = []
  let service!: WindowOwnershipService
  const observe = (at: string) =>
    observations.push({
      at,
      ownerOfB: service.groups.ownerOfTab(WS_ID, b),
      groups: (writing ?? model).workspaces[WS]!.groups.length,
      holderOfB: holders.get('pty-b')
    })
  const ports: WindowOwnershipPorts = {
    windows: {
      isLive: (key) => live.has(key),
      isReady: (key) => live.has(key),
      openWindow: (request) => {
        if (options.readySucceeds !== false) {
          live.add(request.windowKey)
        }
        return true
      },
      waitUntilReady: async (key) => live.has(key),
      destroyWindow: (key) => {
        destroyed.push(key)
        live.delete(key)
      },
      closeWindow: (key) => {
        closed.push(key)
        live.delete(key)
      },
      focusWindow: (key) => {
        focused.push(key)
        return true
      },
      requestRelease: async (windowKey, request) => {
        releases.push({ windowKey, ...(request.tabIds ? { tabIds: request.tabIds } : {}) })
        observe('quiesce')
        const heldInput = Object.fromEntries(
          Object.entries(options.heldInput ?? {}).map(([ptyId, data]) => [
            ptyId,
            [{ data, inputKind: 'driving' as const }]
          ])
        )
        return { transferId: request.transferId, heldInput }
      },
      notifyReleaseAborted: () => {},
      broadcastChanged: () => observe('broadcast'),
      sendMoved: () => {},
      sendMoveFailed: () => {},
      getBounds: () => null,
      listRegisteredWindowKeys: () => [...live],
      getWindowId: (key) => [...live].indexOf(key)
    },
    ptys: {
      movePtyToWindow: (ptyId, to, segments) => {
        if (options.ptyMoveFails) {
          return false
        }
        holders.set(ptyId, to)
        const text = segments?.map((segment) => segment.data).join('')
        held.push({ ptyId, to, ...(text ? { text } : {}) })
        observe(`move:${ptyId}`)
        return true
      },
      bindPtyToWindow: (ptyId, to) => {
        holders.set(ptyId, to)
      },
      clearPtyHolder: (ptyId) => {
        holders.delete(ptyId)
      }
    },
    layout: {
      publishOwnerChange: () => observe('publish'),
      readWorkspace: (ws) => model.workspaces[ws.slice(ws.indexOf('|') + 1)],
      hasLayoutPartition: () => true,
      readWorkspaceTabOverview: options.readWorkspaceTabOverview,
      reportedEditorFiles: (_key, windowId) =>
        options.reportedByWindow?.get([...live][windowId] ?? ''),
      // Main's write, as the real stream does it: reads still see the old layout while the ownership
      // commit runs inside the write, a failed commit vetoes it, and an unchanged layout skips it.
      applyInCommit: async (_ws, command, commit, visibility) => {
        const applied = applyLayoutCommand(model, command, { ...context, visibility })
        if (!applied.ok) {
          return { ok: false, code: applied.code }
        }
        if (applied.model === model) {
          return { ok: true, result: applied.result }
        }
        writing = applied.model
        const committed = commit(applied.result, applied.model.workspaces[WS])
        writing = null
        if (!committed) {
          return { ok: false, code: 'group_set_changed' }
        }
        model = applied.model
        observe('frame')
        return { ok: true, result: applied.result }
      }
    },
    persistence: { setWindowPayload: () => {}, clearWindowPayload: () => {} },
    catalog: {
      getMembershipInput: () => ({
        rows: [
          wt(WS, REPO, { isArchived: options.isArchived?.() ?? false }),
          ...(options.extraRows ?? [])
        ]
      }),
      getRestoreCatalogSnapshot: () => ({
        registeredProjects: new Set([projectIdentityOf(HOST, REPO)]),
        existingFolderWorkspaces: new Set()
      }),
      hasProject: () => true,
      findWorkspaceRow: () => ({ exists: true, isArchived: options.isArchived?.() ?? false }),
      getMainActiveWorkspace: () => ({ hostId: HOST, workspaceKey: WS }),
      getMainActiveRepoId: () => REPO,
      ...(options.isBotHomeTab ? { isBotHomeTab: options.isBotHomeTab } : {})
    }
  }
  service = new WindowOwnershipService(ports)
  service.groups.resolveLayoutWorkspace = () => WS_ID
  const layout = () => model.workspaces[WS]!
  const groupOf = (tabId: string) => layout().groups.find((g) => g.tabOrder.includes(tabId))!.id
  const popOut = async (tabId: string) => {
    const result = await service.groups.claimTab(
      { kind: 'tab', hostId: HOST, workspaceKey: WS, tabId },
      'new-window',
      { cause: 'user' }
    )
    if (!result.ok) {
      throw new Error(result.code)
    }
    return result.windowKey
  }
  /** Shares cover each group once; every bound PTY is held by its tab's window. */
  const assertInvariants = () => {
    const windows = [MAIN_WINDOW_KEY, ...service.claimsSnapshot().claims.map((e) => e.windowKey)]
    const drawn = windows.flatMap((key) => {
      const share = service.shareOf(key, WS_ID)
      if (share.kind === 'all') {
        return layout().groups.map((g) => g.id)
      }
      return share.kind === 'groups' ? [...share.groupIds] : []
    })
    expect([...drawn].sort()).toEqual(
      layout()
        .groups.map((g) => g.id)
        .sort()
    )
    for (const [ptyId, holder] of holders) {
      expect(holder).toBe(service.groups.ownerOfPty(ptyId))
    }
  }
  /** A plain layout write from outside the service (another window, a phone). */
  const write = (command: Parameters<typeof applyLayoutCommand>[1]) => {
    const applied = applyLayoutCommand(model, command, context)
    if (!applied.ok) {
      throw new Error(applied.code)
    }
    model = applied.model
    return applied.result
  }
  return {
    service,
    write,
    extraTabIds: extra?.results.map((result) => result.tabId) ?? [],
    a,
    b,
    c,
    live,
    holders,
    held,
    releases,
    observations,
    destroyed,
    closed,
    focused,
    layout,
    removeWorkspace: () => {
      const { [WS]: _gone, ...rest } = model.workspaces
      model = { ...model, workspaces: rest }
    },
    groupOf,
    popOut,
    assertInvariants
  }
}

describe('tab windows', () => {
  it('pops a tab out atomically: claim, layout, holder and frame change in one task', async () => {
    const h = harness({ heldInput: { 'pty-a': 'a', 'pty-b': 'ls\r' } })
    h.service.bindPty('pty-a', WS_ID, h.a)
    h.service.bindPty('pty-b', WS_ID, h.b)

    const tabWindow = await h.popOut(h.b)

    // Quiesce saw all-old and asked the source to hold only the moved tab.
    expect(h.observations[0]).toEqual({
      at: 'quiesce',
      ownerOfB: MAIN_WINDOW_KEY,
      groups: 1,
      holderOfB: MAIN_WINDOW_KEY
    })
    expect(h.releases).toEqual([{ windowKey: MAIN_WINDOW_KEY, tabIds: [h.b] }])
    // Every later observer (the holder move, the broadcast, the frame) saw all-new.
    for (const seen of h.observations.slice(1)) {
      expect(seen).toEqual({ at: seen.at, ownerOfB: tabWindow, groups: 2, holderOfB: tabWindow })
    }
    expect(h.observations.map((o) => o.at)).toEqual(['quiesce', 'move:pty-b', 'broadcast', 'frame'])
    expect(h.held).toEqual([{ ptyId: 'pty-b', to: tabWindow, text: 'ls\r' }])
    expect(h.holders.get('pty-a')).toBe(MAIN_WINDOW_KEY)
    expect(h.service.shareOf(tabWindow, WS_ID)).toEqual({
      kind: 'groups',
      groupIds: new Set([h.groupOf(h.b)])
    })
    h.assertInvariants()

    // Move back: the tab returns to its old place in the strip and the window closes.
    await h.service.release(tabWindow)
    expect(h.layout().groups.map((g) => g.tabOrder)).toEqual([[h.a, h.b, h.c]])
    expect(h.holders.get('pty-b')).toBe(MAIN_WINDOW_KEY)
    expect(h.closed).toEqual([tabWindow])
    expect(h.service.claimsSnapshot().claims).toEqual([])
    h.assertInvariants()
  })

  it('a failed target changes nothing', async () => {
    const h = harness({ readySucceeds: false })
    h.service.bindPty('pty-b', WS_ID, h.b)

    const result = await h.service.groups.claimTab(
      { kind: 'tab', hostId: HOST, workspaceKey: WS, tabId: h.b },
      'new-window',
      { cause: 'user' }
    )

    expect(result).toEqual({ ok: false, code: 'target_failed' })
    expect(h.layout().groups.map((g) => g.tabOrder)).toEqual([[h.a, h.b, h.c]])
    expect(h.service.claimsSnapshot().claims).toEqual([])
    expect(h.holders.get('pty-b')).toBe(MAIN_WINDOW_KEY)
    expect(h.releases).toEqual([])
    expect(h.destroyed).toHaveLength(1)
  })

  // Why: cleanup and delete ask this before they remove a workspace whose unsaved text is elsewhere.
  it('lists a workspace another window shows whole only when it is named', async () => {
    const h = harness()
    const ref: WindowWorkspaceRef = { hostId: HOST, workspaceKey: WS }
    const tabsSeenFrom = (windowKey: string, alsoIn?: WindowWorkspaceRef[]) =>
      h.service.groups
        .listOtherWindowTabs(windowKey, alsoIn)
        .map((tab) => ({ tabId: tab.tabId, windowKey: tab.windowKey }))
    const claimed = await h.service.claim({ kind: 'workspace', ...ref }, 'new-window', {
      cause: 'user'
    })
    const workspaceWindow = claimed.ok ? claimed.windowKey : ''

    expect(tabsSeenFrom(MAIN_WINDOW_KEY)).toEqual([])
    expect(tabsSeenFrom(workspaceWindow, [ref])).toEqual([])
    expect(tabsSeenFrom(MAIN_WINDOW_KEY, [ref])).toEqual(
      [h.a, h.b, h.c].map((tabId) => ({ tabId, windowKey: workspaceWindow }))
    )

    await h.service.release(workspaceWindow)
    expect(tabsSeenFrom(MAIN_WINDOW_KEY, [ref])).toEqual([])
    expect(tabsSeenFrom('another-window', [ref])).toEqual(
      [h.a, h.b, h.c].map((tabId) => ({ tabId, windowKey: MAIN_WINDOW_KEY }))
    )
  })

  // Why: windows draw one host's tabs for a shared id, so the other host's unsaved text must come from its own partition.
  it('finds the unsaved files of the named host when two hosts share a workspace id', async () => {
    const SERVER = toRuntimeExecutionHostId('server-1')
    const SSH = toSshExecutionHostId('build')
    const partition = (
      hostId: ExecutionHostId,
      files: Pick<
        PersistedOpenFile,
        'relativePath' | 'runtimeEnvironmentId' | 'dirtyDraftContent'
      >[]
    ) => {
      const session = addWorkspace(
        emptySession(),
        WS,
        [
          {
            id: `${hostId}-group`,
            tabs: files.map((file) => ({ id: `/${file.relativePath}`, kind: 'editor' as const }))
          }
        ],
        hostId
      )
      session.openFilesByWorktree = {
        [WS]: files.map((file) => ({
          dirtyDraftContent: 'unsaved',
          ...file,
          filePath: `/${file.relativePath}`,
          worktreeId: WS,
          language: 'plaintext'
        }))
      }
      return loadWorkspaceLayoutWithoutReport(hostId, session, {
        mintId: (seed) => `${hostId}:${seed}`,
        mintLeafId: (seed) => `${hostId}:${seed}`
      })
    }
    const partitions = new Map([
      [
        HOST,
        partition(HOST, [
          { relativePath: 'unmarked.txt' },
          {
            relativePath: 'server-drawn.txt',
            runtimeEnvironmentId: 'server-1'
          }
        ])
      ],
      [SERVER, partition(SERVER, [{ relativePath: 'server-kept.txt' }])],
      [SSH, partition(SSH, [{ relativePath: 'ssh-kept.txt', dirtyDraftContent: undefined }])]
    ])
    const { readWorkspaceTabOverview } = splitWorkspaceLayoutPort({
      ownership: harness().service,
      sessionHostOf: () => HOST,
      readPartition: (hostId) => partitions.get(hostId) ?? null,
      resolveWorkspace: () => WS_ID,
      apply: async () => ({ ok: false, code: 'workspace_not_found' })
    })
    const reportedByWindow = new Map<string, Readonly<Record<string, ReportedEditorFile>>>()
    const h = harness({
      readWorkspaceTabOverview,
      reportedByWindow,
      extraRows: [wt(WS, REPO, { hostId: SERVER }), wt(WS, REPO, { hostId: SSH })]
    })
    const editorsOf = (hostId: ExecutionHostId) =>
      h.service.groups
        .listOtherWindowTabs(MAIN_WINDOW_KEY, [{ hostId, workspaceKey: WS }])
        .map((tab) => ({
          hostId: tab.hostId,
          secondaryText: tab.secondaryText,
          isDirty: tab.isDirty
        }))
    const claimAndListEditors = async (hostId: ExecutionHostId) => {
      const claimed = await h.service.claim(
        { kind: 'workspace', hostId, workspaceKey: WS },
        'new-window',
        { cause: 'user' }
      )
      expect(claimed.ok).toBe(true)
      return editorsOf(hostId)
    }

    expect(await claimAndListEditors(SERVER)).toEqual([
      { hostId: SERVER, secondaryText: 'server-kept.txt', isDirty: true },
      { hostId: SERVER, secondaryText: 'unmarked.txt', isDirty: true },
      { hostId: SERVER, secondaryText: 'server-drawn.txt', isDirty: true }
    ])
    // A file in an SSH workspace is saved without its host.
    expect(await claimAndListEditors(SSH)).toEqual([
      { hostId: SSH, secondaryText: 'ssh-kept.txt', isDirty: false },
      { hostId: SSH, secondaryText: 'unmarked.txt', isDirty: true }
    ])

    // The SSH window reports nothing unsaved, but the window of the drawn local workspace does.
    const drawn = await h.service.claim(
      { kind: 'workspace', hostId: HOST, workspaceKey: WS },
      'new-window',
      { cause: 'user' }
    )
    const sshWindow = h.service.ownerOf(workspaceIdentityOf(SSH, WS))
    const drawnWindow = drawn.ok ? drawn.windowKey : ''
    expect(new Set([MAIN_WINDOW_KEY, sshWindow, drawnWindow]).size).toBe(3)
    reportedByWindow.set(sshWindow, {})
    reportedByWindow.set(drawnWindow, { '/unmarked.txt': { isDirty: true } })
    const unmarked = { hostId: SSH, secondaryText: 'unmarked.txt' }
    expect(editorsOf(SSH)).toContainEqual({ ...unmarked, isDirty: true })
    partitions.delete(SSH)
    expect(editorsOf(SSH)).toContainEqual({ ...unmarked, isDirty: true })

    reportedByWindow.set(drawnWindow, {})
    expect(editorsOf(SSH)).toContainEqual({ ...unmarked, isDirty: false })
  })

  it('a workspace move leaves the PTYs of claimed groups in their tab window', async () => {
    const h = harness()
    h.service.bindPty('pty-a', WS_ID, h.a)
    h.service.bindPty('pty-b', WS_ID, h.b)
    const workspaceClaim: WindowClaim = { kind: 'workspace', hostId: HOST, workspaceKey: WS }
    const claimed = await h.service.claim(workspaceClaim, 'new-window', { cause: 'user' })
    const workspaceWindow = claimed.ok ? claimed.windowKey : ''
    expect(h.holders.get('pty-a')).toBe(workspaceWindow)

    const tabWindow = await h.popOut(h.b)
    expect(h.holders.get('pty-b')).toBe(tabWindow)
    await h.service.release(workspaceWindow)

    expect(h.service.ownerOf(WS_ID)).toBe(MAIN_WINDOW_KEY)
    expect(h.holders.get('pty-a')).toBe(MAIN_WINDOW_KEY)
    expect(h.holders.get('pty-b')).toBe(tabWindow)
    h.assertInvariants()

    // Closing the tab window now returns its tab to main, into its origin strip.
    await h.service.handleWindowClosing(tabWindow, null)
    expect(h.layout().groups.map((g) => g.tabOrder)).toEqual([[h.a, h.b, h.c]])
    expect(h.holders.get('pty-b')).toBe(MAIN_WINDOW_KEY)
  })

  it('reserves restored group claims before the first snapshot, and drops claims on missing groups', async () => {
    const h = harness()
    const group = h.groupOf(h.a)
    const claim = (groupId: string): WindowClaim => ({
      kind: 'group',
      hostId: HOST,
      workspaceKey: WS,
      groupId
    })

    await h.service.beginRestore(
      Promise.resolve([
        persisted('tab-window', 'tab', [claim(group)]),
        persisted('gone-window', 'tab', [claim('missing-group')])
      ])
    )

    // Before any window opens: main draws nothing claimed, and the claimed tab's owner is its window.
    expect(h.service.shareOf(MAIN_WINDOW_KEY, WS_ID)).toEqual({
      kind: 'groups',
      groupIds: new Set()
    })
    expect(h.service.groups.ownerOfTab(WS_ID, h.a)).toBe('tab-window')

    h.live.add('tab-window')
    await h.service.finishRestore(new Set(['tab-window']))
    await h.service.waitForOwnershipSettled()
    expect(h.service.claimsSnapshot().claims.map((entry) => entry.windowKey)).toEqual([
      'tab-window'
    ])
    // A workspace gone from a loaded layout drops its group claims.
    h.removeWorkspace()
    h.service.groups.noteLayoutCommitted()
    await h.service.waitForOwnershipSettled()
    expect(h.service.claimsSnapshot().claims).toEqual([])
  })

  it('reserves an already retained terminal before its tab window reconnects', async () => {
    const h = harness({ ptyMoveFails: true })
    h.service.bindPty('pty-b', WS_ID, h.b)
    const group: WindowClaim = {
      kind: 'group',
      hostId: HOST,
      workspaceKey: WS,
      groupId: h.groupOf(h.b)
    }

    await h.service.beginRestore(Promise.resolve([persisted('tab-window', 'tab', [group])]), {})

    expect(h.holders.get('pty-b')).toBe('tab-window')
    h.assertInvariants()
  })

  it('a holder move that fails inside the write vetoes it: no split, no claim', async () => {
    const h = harness({ ptyMoveFails: true })
    h.service.bindPty('pty-b', WS_ID, h.b)
    const before = structuredClone(h.layout())

    await expect(h.popOut(h.b)).rejects.toThrow()

    expect(h.layout()).toEqual(before)
    expect(h.service.claimsSnapshot().claims).toEqual([])
  })

  it('held input for a pane in a tab window goes to that window when its workspace moves', async () => {
    const h = harness({ heldInput: { 'pty-b': 'ls\r' } })
    h.service.bindPty('pty-b', WS_ID, h.b)
    const tabWindow = await h.popOut(h.b)
    h.held.length = 0

    const moved = await h.service.claim(
      { kind: 'workspace', hostId: HOST, workspaceKey: WS },
      'new-window',
      { cause: 'user' }
    )
    expect(moved.ok).toBe(true)

    expect(h.held.filter((entry) => entry.ptyId === 'pty-b').map((entry) => entry.to)).toEqual([
      tabWindow
    ])
    h.assertInvariants()
  })

  it('a move back the origin strip refuses leaves the tabs where they are and drops the claim', async () => {
    const file = { filePath: '/w/a.ts', relativePath: 'a.ts', language: 'typescript' }
    const h = harness({
      more: () => [
        { type: 'openEditorTab', workspace: WS, fileId: '/w/a.ts', contentType: 'editor', file }
      ]
    })
    const [editor] = h.extraTabIds
    const tabWindow = await h.popOut(editor!)
    const popped = h.groupOf(editor!)
    // The origin strip opens the same file again, so the popped tab cannot return into it.
    const origin = h.groupOf(h.a)
    const again = h.write({
      type: 'openEditorTab',
      workspace: WS,
      fileId: '/w/a.ts',
      contentType: 'editor',
      file,
      groupId: origin
    })
    expect(again.tabId).not.toBe(editor)

    await h.service.release(tabWindow)

    expect(h.groupOf(editor!)).toBe(popped)
    expect(h.service.claimsSnapshot().claims).toEqual([])
    expect(h.closed).toEqual([tabWindow])
  })
})
