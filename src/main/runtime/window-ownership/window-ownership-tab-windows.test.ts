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
import { applyLayoutCommand } from '../../../shared/workspace-layout/workspace-layout-commands'
import type { WorkspaceLayoutModel } from '../../../shared/workspace-layout/workspace-layout-model'
import '../../../shared/workspace-layout/persistence/workspace-layout-save'
import { layoutGroupsVisibility } from '../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'
import { foldPoppedOutGroups } from '../../../shared/workspace-layout/client-views/fold-popped-out-groups'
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
  let beforeApplyInCommit:
    | ((
        command: Parameters<typeof applyLayoutCommand>[1]
      ) => Awaited<ReturnType<NonNullable<WindowOwnershipPorts['layout']['applyInCommit']>>> | void)
    | undefined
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
        const overridden = beforeApplyInCommit?.(command)
        if (overridden) {
          return overridden
        }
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
    assertInvariants,
    setBeforeApplyInCommit: (fn: typeof beforeApplyInCommit) => {
      beforeApplyInCommit = fn
    }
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

  it('a group-scoped host window cannot erase another window returnTo via splitGroup', async () => {
    const h = harness()
    const origin = h.groupOf(h.a)
    const tabWindow = await h.popOut(h.b)
    const returnToBefore = () =>
      h.service
        .claimsSnapshot()
        .claims.find((entry) => entry.windowKey === tabWindow)
        ?.claims.find((claim) => claim.kind === 'group')?.returnTo
    expect(returnToBefore()).toEqual({ groupId: origin, beforeTabId: h.c })

    const hostVisibility = layoutGroupsVisibility(h.layout(), new Set([origin]))
    const fromHost = await h.service.groups.routeLayoutCommand(
      { type: 'splitGroup', workspace: WS, tabId: h.b, besideGroupId: origin, direction: 'right' },
      hostVisibility
    )
    expect(fromHost).toMatchObject({ ok: true })
    expect(returnToBefore()).toEqual({ groupId: origin, beforeTabId: h.c })

    const fromPaired = await h.service.groups.routeLayoutCommand({
      type: 'splitGroup',
      workspace: WS,
      tabId: h.b,
      besideGroupId: origin,
      direction: 'right'
    })
    expect(fromPaired).toMatchObject({ ok: true })
    expect(returnToBefore()).toBeUndefined()
  })

  it('reconciles a stale pop-out claim after a refused folded remote reorder unlocks', async () => {
    const h = harness({
      more: () => [{ type: 'createTerminalTab', workspace: WS }]
    })
    const [d] = h.extraTabIds
    const origin = h.groupOf(h.a)
    const foldedWindow = await h.popOut(h.b)
    const doomedWindow = await h.popOut(h.c)
    expect(d).toBeDefined()

    let skippedWhileLocked = false
    h.setBeforeApplyInCommit((command) => {
      if (command.type !== 'moveTab') {
        return
      }
      skippedWhileLocked = h.service.groups.isTransferring(WS_ID)
      h.write({ type: 'closeTabs', workspace: WS, tabIds: [h.c], force: true })
      h.service.groups.noteLayoutCommitted()
      return { ok: false, code: 'tab_not_found' }
    })

    const reply = await h.service.groups.routeLayoutCommand(
      {
        type: 'moveTab',
        workspace: WS,
        tabId: h.a,
        toGroupId: origin,
        index: 1,
        afterTabId: h.b
      },
      undefined,
      true
    )
    await h.service.waitForOwnershipSettled()

    expect(skippedWhileLocked).toBe(true)
    expect(reply).toEqual({ ok: false, code: 'tab_not_found' })
    expect(h.closed).toEqual([doomedWindow])
    expect(h.service.claimsSnapshot().claims.map((entry) => entry.windowKey)).toEqual([
      foldedWindow
    ])
  })

  it('vetoes a folded remote moveTab when a host same-group move commits before it', async () => {
    const h = harness({
      more: () => [
        { type: 'createTerminalTab', workspace: WS },
        { type: 'createTerminalTab', workspace: WS }
      ]
    })
    const [d, e] = h.extraTabIds
    if (!d || !e) {
      throw new Error('expected extra tabs d and e')
    }
    const origin = h.groupOf(h.a)
    const tabWindow = await h.popOut(h.b)
    expect(h.layout().groups.find((g) => g.id === origin)?.tabOrder).toEqual([h.a, h.c, d, e])

    let hostMoved = false
    h.setBeforeApplyInCommit((command) => {
      if (command.type === 'moveTab' && !hostMoved) {
        hostMoved = true
        h.write({ type: 'moveTab', workspace: WS, tabId: h.a, toGroupId: origin, index: 3 })
      }
    })

    const reply = await h.service.groups.routeLayoutCommand(
      {
        type: 'moveTab',
        workspace: WS,
        tabId: d,
        toGroupId: origin,
        index: 2,
        afterTabId: h.b
      },
      undefined,
      true
    )

    expect(hostMoved).toBe(true)
    expect(reply).toEqual({ ok: false, code: 'group_set_changed' })
    expect(h.layout().groups.find((g) => g.id === origin)?.tabOrder).toEqual([h.c, d, e, h.a])
    const returnTo = h.service
      .claimsSnapshot()
      .claims.find((entry) => entry.windowKey === tabWindow)
      ?.claims.find((claim) => claim.kind === 'group')?.returnTo
    expect(returnTo).toEqual({ groupId: origin, beforeTabId: h.c })
    const folded = foldPoppedOutGroups(
      {
        groups: h.layout().groups.map((g) => ({ id: g.id, tabIds: g.tabOrder })),
        tabs: h.layout().tabs,
        ...(h.layout().groupLayout ? { groupLayout: h.layout().groupLayout } : {})
      } as Parameters<typeof foldPoppedOutGroups>[0],
      h.service.poppedOutFoldsFor(WS_ID)
    )
    expect(folded.groups[0]?.tabIds).toEqual([h.b, h.c, d, e, h.a])
  })
})
