import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  projectIdentityOf,
  workspaceIdentityOf,
  type WindowClaim
} from '../../../shared/window-ownership/window-claims'
import { persisted, wt } from '../../../shared/window-ownership/window-ownership.test-fixture'
import {
  build,
  testContext,
  WS
} from '../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import { layoutGroupsVisibility } from '../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'
import { applyLayoutCommand } from '../../../shared/workspace-layout/workspace-layout-commands'
import type { WorkspaceLayoutModel } from '../../../shared/workspace-layout/workspace-layout-model'
import '../../../shared/workspace-layout/persistence/workspace-layout-save'
import { RuntimeSplitWorkspaces } from './runtime-split-workspace-layout'
import { WindowOwnershipService } from './window-ownership'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import {
  ownerOfBoundPty,
  ownerOfWorkspaceBrowserPage,
  ownerOfWorkspaceTab,
  setWindowOwnershipReader
} from './window-ownership-reader'

const HOST = LOCAL_EXECUTION_HOST_ID
const WS_ID = workspaceIdentityOf(HOST, WS)
const REPO = WS.split('::')[0]!

type Observation = {
  readonly at: string
  readonly ownerOfB: string
  readonly groups: number
  readonly holderOfB: string | undefined
}

/** The runtime's split-workspace entry points over the service (its stream reads are not used here). */
function runtimeSplitWorkspaces(ownership: WindowOwnershipService): RuntimeSplitWorkspaces {
  return new RuntimeSplitWorkspaces({
    ownership,
    sessionHostOf: () => null,
    readPartition: () => null,
    resolveWorkspace: () => WS_ID,
    apply: async () => ({ ok: false, code: 'invalid_params' })
  })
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
      listRegisteredWindowKeys: () => [...live]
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

  it('pops out a file open in two groups: the other same-kind tab closes into it', async () => {
    const h = harness({
      more: (model) => {
        const first = model.workspaces[WS]!.groups[0]!.id
        const file = { filePath: '/w/a.ts', relativePath: 'a.ts', language: 'typescript' }
        return [
          { type: 'openEditorTab', workspace: WS, fileId: '/w/a.ts', contentType: 'editor', file },
          {
            type: 'openEditorTab',
            workspace: WS,
            fileId: '/w/a.ts',
            contentType: 'editor',
            file,
            groupId: 'beside',
            split: { besideGroupId: first, direction: 'right' }
          }
        ]
      }
    })
    const [left, right] = h.extraTabIds
    if (!left || !right) {
      throw new Error('expected two editor tabs')
    }
    expect(left).not.toBe(right)

    const tabWindow = await h.popOut(left)

    // One tab shows the file, in the tab window; the other window keeps none of it.
    expect(h.layout().tabs.map((tab) => tab.id)).toContain(left)
    expect(h.layout().tabs.map((tab) => tab.id)).not.toContain(right)
    expect(h.service.groups.ownerOfTab(WS_ID, left)).toBe(tabWindow)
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

  it('runs a cross-owner moveTab as a transfer, and the holder follows the tab', async () => {
    const h = harness()
    h.service.bindPty('pty-a', WS_ID, h.a)
    const tabWindow = await h.popOut(h.b)
    h.releases.length = 0

    const reply = await h.service.groups.routeLayoutCommand({
      type: 'moveTab',
      workspace: WS,
      tabId: h.a,
      toGroupId: h.groupOf(h.b),
      index: 1
    })

    expect(reply?.ok).toBe(true)
    expect(h.releases).toEqual([{ windowKey: MAIN_WINDOW_KEY, tabIds: [h.a] }])
    expect(h.groupOf(h.a)).toBe(h.groupOf(h.b))
    expect(h.holders.get('pty-a')).toBe(tabWindow)
    h.assertInvariants()
  })

  it('a split beside a claimed group joins its tab window', async () => {
    const h = harness()
    const tabWindow = await h.popOut(h.b)
    const created = await h.service.groups.routeLayoutCommand({
      type: 'createTerminalTab',
      workspace: WS,
      tabId: 'new-tab',
      groupId: 'below',
      split: { besideGroupId: h.groupOf(h.b), direction: 'down' }
    })

    expect(created).toMatchObject({ ok: true })
    expect(h.groupOf('new-tab')).toBe('below')
    expect(h.service.groups.ownerOfTab(WS_ID, 'new-tab')).toBe(tabWindow)
    h.assertInvariants()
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

  it('binds a new PTY in a claimed group to the tab window', async () => {
    const h = harness()
    const tabWindow = await h.popOut(h.b)
    h.service.bindPty('pty-new', WS_ID, h.b)
    h.service.bindPty('pty-other', WS_ID, h.c)
    expect(h.holders.get('pty-new')).toBe(tabWindow)
    expect(h.holders.get('pty-other')).toBe(MAIN_WINDOW_KEY)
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

  it('routes tab, pane and browser-page readers to the tab window', async () => {
    const h = harness()
    h.service.bindPty('pty-b', WS_ID, h.b)
    const tabWindow = await h.popOut(h.b)
    setWindowOwnershipReader(h.service)
    try {
      expect(ownerOfWorkspaceTab(WS_ID, h.b)).toBe(tabWindow)
      expect(ownerOfWorkspaceTab(WS_ID, h.a)).toBe(MAIN_WINDOW_KEY)
      expect(ownerOfWorkspaceTab(WS_ID, null)).toBe(MAIN_WINDOW_KEY)
      expect(ownerOfBoundPty('pty-b')).toBe(tabWindow)
      expect(ownerOfWorkspaceBrowserPage(WS_ID, 'no-such-page')).toBe(MAIN_WINDOW_KEY)
    } finally {
      setWindowOwnershipReader(null)
    }
  })

  it('a claim change with no layout write publishes it; a split pop-out rides its write', async () => {
    const h = harness({
      more: (model) => [
        {
          type: 'splitGroup',
          workspace: WS,
          tabId: model.workspaces[WS]!.tabs[2]!.id,
          besideGroupId: model.workspaces[WS]!.groups[0]!.id,
          direction: 'right'
        }
      ]
    })
    const count = (at: string) => h.observations.filter((o) => o.at === at).length

    // c has a group of its own: the pop-out is a claim and nothing else.
    await h.popOut(h.c)
    expect([count('publish'), count('frame')]).toEqual([1, 0])

    h.observations.length = 0
    await h.popOut(h.b)
    expect([count('publish'), count('frame')]).toEqual([0, 1])
    expect(h.service.hasNonMainOwners()).toBe(true)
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

  it('a whole group moved into a tab window keeps its place, and closing the window leaves it there', async () => {
    const h = harness({
      more: (model) => [
        {
          type: 'splitGroup',
          workspace: WS,
          tabId: model.workspaces[WS]!.tabs[2]!.id,
          besideGroupId: model.workspaces[WS]!.groups[0]!.id,
          direction: 'right'
        }
      ]
    })
    const tabWindow = await h.popOut(h.a)
    const tree = structuredClone(h.layout().groupLayout)
    const groupC = h.groupOf(h.c)

    const moved = await h.service.groups.claimGroup(
      { kind: 'group', hostId: HOST, workspaceKey: WS, groupId: groupC },
      { windowKey: tabWindow },
      { cause: 'user' }
    )
    expect(moved).toEqual({ ok: true, windowKey: tabWindow })
    expect(h.layout().groupLayout).toEqual(tree)
    expect(h.service.groups.ownerOfGroup(WS_ID, groupC)).toBe(tabWindow)
    h.assertInvariants()

    await h.service.release(tabWindow)
    expect(h.groupOf(h.c)).toBe(groupC)
    expect(h.layout().groupLayout).toEqual(tree)
    expect(h.service.claimsSnapshot().claims).toEqual([])
    h.assertInvariants()
  })

  it('opening a file another window shows focuses its tab there instead of opening it twice', async () => {
    const file = { filePath: '/w/a.ts', relativePath: 'a.ts', language: 'typescript' }
    const h = harness({
      more: () => [
        { type: 'openEditorTab', workspace: WS, fileId: '/w/a.ts', contentType: 'editor', file }
      ]
    })
    const [editor] = h.extraTabIds
    const tabWindow = await h.popOut(editor!)
    const tabs = h.layout().tabs.length
    const share = h.service.shareOf(MAIN_WINDOW_KEY, WS_ID)
    const mainSees = layoutGroupsVisibility(
      h.layout(),
      share.kind === 'groups' ? share.groupIds : new Set()
    )

    const reply = await h.service.groups.routeLayoutCommand(
      {
        type: 'openEditorTab',
        workspace: WS,
        tabId: 'opened-again',
        fileId: '/w/a.ts',
        contentType: 'editor',
        file
      },
      mainSees
    )

    expect(reply).toEqual({ ok: true, result: { tabId: editor } })
    expect(h.layout().tabs).toHaveLength(tabs)
    expect(h.focused.at(-1)).toBe(tabWindow)

    // The CLI, agents and phones send no share; a file or a diff of it opens where it is shown too.
    const split = runtimeSplitWorkspaces(h.service)
    h.focused.length = 0
    const fromCli = await split.route(
      {
        type: 'openEditorTab',
        workspace: WS,
        tabId: 'cli',
        fileId: '/w/a.ts',
        contentType: 'editor',
        file
      },
      undefined
    )
    const diff = await split.route(
      {
        type: 'openEditorTab',
        workspace: WS,
        tabId: 'phone-diff',
        fileId: 'diff:unstaged:a.ts',
        contentType: 'diff',
        view: { view: { mode: 'diff', diffSource: 'unstaged' }, file: { ...file, worktreeId: WS } }
      },
      undefined
    )
    expect([fromCli, diff]).toEqual([
      { ok: true, result: { tabId: editor } },
      { ok: true, result: { tabId: editor } }
    ])
    expect(h.layout().tabs).toHaveLength(tabs)
    expect(h.focused).toEqual([tabWindow, tabWindow])
  })

  it('routes a tab move from any sender as a transfer; the commit’s own apply is not routed again', async () => {
    const h = harness()
    h.service.bindPty('pty-a', WS_ID, h.a)
    const tabWindow = await h.popOut(h.b)
    const split = runtimeSplitWorkspaces(h.service)
    const move = {
      type: 'moveTab' as const,
      workspace: WS,
      tabId: h.a,
      toGroupId: h.groupOf(h.b),
      index: 1
    }

    expect(split.route(move, { onApplied: () => true })).toBeNull()
    // A phone's move-to-group: no window, no share.
    const reply = await split.route(move, undefined)

    expect(reply).toMatchObject({ ok: true })
    expect(h.groupOf(h.a)).toBe(h.groupOf(h.b))
    expect(h.holders.get('pty-a')).toBe(tabWindow)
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

  it('puts a pinned tab after the pinned tabs of the tab window it joins', async () => {
    const h = harness({ more: () => [{ type: 'createTerminalTab', workspace: WS }] })
    const d = h.extraTabIds[0]!
    const windowKey = await h.popOut(h.c)
    const into = (tabId: string) =>
      h.service.groups.moveTabs(
        { hostId: HOST, workspaceKey: WS, tabIds: [tabId], target: { windowKey } },
        { cause: 'user' }
      )
    await into(d)
    h.write({ type: 'setTabProps', workspace: WS, tabId: h.a, isPinned: true })
    h.write({ type: 'setTabProps', workspace: WS, tabId: h.c, isPinned: true })
    await into(h.a)
    expect(h.layout().groups.find((g) => g.id === h.groupOf(h.c))?.tabOrder).toEqual([h.c, h.a, d])
    h.assertInvariants()
  })

  it('lists hidden tabs in other windows of a split workspace and notifies state change when tab count changes', async () => {
    const h = harness()
    const tabWindow = await h.popOut(h.b)

    // Workspace owner sees only the tab held by the tab window; tab window sees only main's tabs.
    const hiddenFromMain = h.service.groups.listOtherWindowTabs(MAIN_WINDOW_KEY)
    expect(
      hiddenFromMain.map((entry) => ({ tabId: entry.tabId, windowKey: entry.windowKey }))
    ).toEqual([{ tabId: h.b, windowKey: tabWindow }])
    const hiddenFromTabWin = h.service.groups.listOtherWindowTabs(tabWindow)
    expect(
      hiddenFromTabWin.map((entry) => ({ tabId: entry.tabId, windowKey: entry.windowKey }))
    ).toEqual([
      { tabId: h.a, windowKey: MAIN_WINDOW_KEY },
      { tabId: h.c, windowKey: MAIN_WINDOW_KEY }
    ])

    // Adding a tab inside the tab window triggers onStateChanged so the focused Window menu refreshes.
    let stateChanges = 0
    const unsub = h.service.onStateChanged(() => {
      stateChanges += 1
    })
    h.write({ type: 'createTerminalTab', workspace: WS, groupId: h.groupOf(h.b) })
    h.service.groups.noteLayoutCommitted()
    unsub()
    expect(stateChanges).toBe(1)
  })

  it('lists tabs from popped-out bot windows without broadening Cmd+J overview to plain workspace or project windows', async () => {
    const botHome = 'folder:bot-home-overview'
    const projectRepo = 'repo-project-overview'
    const projectWs = `${projectRepo}::/work/proj-ws`
    const h = harness({ extraRows: [wt(botHome, REPO), wt(projectWs, projectRepo)] })
    h.write({ type: 'createTerminalTab', workspace: projectWs, tabId: 'proj-tab-1' })

    // Popping out WS as a plain workspace window alone must not add its tabs to main's Cmd+J overview.
    const wsClaimed = await h.service.claim(
      { kind: 'workspace', hostId: HOST, workspaceKey: WS },
      'new-window',
      { cause: 'user' }
    )
    expect(wsClaimed.ok).toBe(true)
    expect(h.service.groups.listOtherWindowTabs(MAIN_WINDOW_KEY)).toEqual([])

    // Keep the workspace window AND add a project window open at the same time as the bot window:
    // main's overview must still expose ONLY the bot window's tabs, never every owner's.
    const projectClaimed = await h.service.claim(
      { kind: 'project', hostId: HOST, repoId: projectRepo },
      'new-window',
      { cause: 'user' }
    )
    expect(projectClaimed.ok).toBe(true)

    h.write({ type: 'createTerminalTab', workspace: botHome, tabId: 'bot-tab-1' })
    const botClaimed = await h.service.claim(
      { kind: 'bot', hostId: HOST, homeWorkspaceKey: botHome, botId: 'bot-overview' },
      'new-window',
      { cause: 'user' }
    )
    expect(botClaimed.ok).toBe(true)
    const botWindowKey = botClaimed.ok ? botClaimed.windowKey : ''
    expect(
      h.service.groups
        .listOtherWindowTabs(MAIN_WINDOW_KEY)
        .map((entry) => ({ tabId: entry.tabId, windowKey: entry.windowKey }))
    ).toEqual([{ tabId: 'bot-tab-1', windowKey: botWindowKey }])
  })

  it('publishes agentSessionIds in splitByWorkspace for reopened agent-chat-tab-v1-* tab ids', async () => {
    const h = harness({
      more: () => [
        {
          type: 'openAgentSessionTab',
          workspace: WS,
          tabId: 'agent-chat-tab-v1-1234',
          sessionId: 'side-reopened',
          agent: 'codex'
        }
      ]
    })
    const [chatTabId] = h.extraTabIds
    expect(chatTabId).toBe('agent-chat-tab-v1-1234')

    const tabWindow = await h.popOut(chatTabId!)
    expect(h.service.claimsSnapshot().splitByWorkspace?.[WS_ID]).toEqual([
      {
        windowKey: tabWindow,
        tabIds: ['agent-chat-tab-v1-1234'],
        agentSessionIds: ['side-reopened']
      }
    ])
    expect(h.service.groups.ownerOfTab(WS_ID, 'agent-session:side-reopened')).toBe(tabWindow)
    h.assertInvariants()
  })

  it('says a split workspace may have a group chat open only when it does', async () => {
    const without = harness()
    await without.popOut(without.b)
    expect(without.service.claimsSnapshot().splitByWorkspace?.[WS_ID]?.[0]?.mayHaveRoom).toBe(
      undefined
    )
    const withRoom = harness({
      more: () => [{ type: 'openRoomTab', workspace: WS, botGroupId: 'group-1' }]
    })
    await withRoom.popOut(withRoom.b)
    expect(withRoom.service.claimsSnapshot().splitByWorkspace?.[WS_ID]?.[0]?.mayHaveRoom).toBe(true)
  })

  it('refuses popping out a bot locked Home tab via claimTab, claimGroup, and moveTabs', async () => {
    const h = harness({
      more: () => [
        {
          type: 'openAgentSessionTab',
          workspace: WS,
          tabId: 'agent-chat-tab-v1-home',
          sessionId: 'home-session',
          agent: 'codex'
        },
        {
          type: 'openAgentSessionTab',
          workspace: WS,
          tabId: 'agent-chat-tab-v1-side',
          sessionId: 'side-session',
          agent: 'codex'
        }
      ],
      isBotHomeTab: (_hostId, _workspaceKey, tab) =>
        tab.kind === 'agent-session' && tab.entityId === 'home-session'
    })
    const [homeTabId, sideTabId] = h.extraTabIds
    const homeGroupId = h.groupOf(homeTabId!)

    // Direct tab pop-out (e.g. CLI or window.claim tab) is refused.
    expect(
      await h.service.groups.claimTab(
        { kind: 'tab', hostId: HOST, workspaceKey: WS, tabId: homeTabId! },
        'new-window',
        { cause: 'user' }
      )
    ).toEqual({ ok: false, code: 'invalid_target' })

    // Whole-group pop-out containing Home is refused.
    expect(
      await h.service.groups.claimGroup(
        { kind: 'group', hostId: HOST, workspaceKey: WS, groupId: homeGroupId },
        'new-window',
        { cause: 'user' }
      )
    ).toEqual({ ok: false, code: 'invalid_target' })

    // A side chat still pops out cleanly, and moving Home into that tab window is refused.
    const tabWindow = await h.popOut(sideTabId!)
    expect(
      await h.service.groups.moveTabs(
        { hostId: HOST, workspaceKey: WS, tabIds: [homeTabId!], target: { windowKey: tabWindow } },
        { cause: 'user' }
      )
    ).toEqual({ ok: false, code: 'invalid_target' })

    expect(h.service.groups.ownerOfTab(WS_ID, homeTabId!)).toBe(MAIN_WINDOW_KEY)
    expect(h.service.groups.ownerOfTab(WS_ID, sideTabId!)).toBe(tabWindow)
    expect(h.service.groups.ownerOfTab(WS_ID, 'agent-session:home-session')).toBe(MAIN_WINDOW_KEY)
    expect(h.service.groups.ownerOfTab(WS_ID, 'agent-session:side-session')).toBe(tabWindow)
    h.assertInvariants()
  })

  it('refuses popping out a tab or group from an archived workspace without splitting or opening a window', async () => {
    let archived = false
    const h = harness({ isArchived: () => archived })

    // Pop out tab b while active so we can also verify moving into a tab window vs moving back once archived.
    const tabWindow = await h.popOut(h.b)
    expect(h.layout().groups).toHaveLength(2)

    archived = true
    const groupOfA = h.groupOf(h.a)

    // Popping out a tab to a new window is refused without splitting the group or opening a window.
    expect(
      await h.service.groups.claimTab(
        { kind: 'tab', hostId: HOST, workspaceKey: WS, tabId: h.a },
        'new-window',
        { cause: 'user' }
      )
    ).toEqual({ ok: false, code: 'workspace_archived' })
    expect(h.layout().groups).toHaveLength(2)
    expect(h.live.size).toBe(2)

    // Popping out a whole group to a new window is refused without opening a window.
    expect(
      await h.service.groups.claimGroup(
        { kind: 'group', hostId: HOST, workspaceKey: WS, groupId: groupOfA },
        'new-window',
        { cause: 'user' }
      )
    ).toEqual({ ok: false, code: 'workspace_archived' })
    expect(h.live.size).toBe(2)

    // Moving a tab into an existing tab window of an archived workspace is also refused.
    expect(
      await h.service.groups.moveTabs(
        { hostId: HOST, workspaceKey: WS, tabIds: [h.a], target: { windowKey: tabWindow } },
        { cause: 'user' }
      )
    ).toEqual({ ok: false, code: 'workspace_archived' })

    // Moving a tab back to its workspace owner stays allowed.
    expect(
      await h.service.groups.moveTabs(
        { hostId: HOST, workspaceKey: WS, tabIds: [h.b], target: { windowKey: MAIN_WINDOW_KEY } },
        { cause: 'user' }
      )
    ).toEqual({ ok: true, windowKey: MAIN_WINDOW_KEY })
    expect(h.layout().groups).toHaveLength(1)
    expect(h.service.claimsSnapshot().claims).toEqual([])
    h.assertInvariants()
  })
})
