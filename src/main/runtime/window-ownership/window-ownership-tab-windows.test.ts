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

/** Fake windows and PTY holders around the real service and real layout commands (the layout port). */
function harness(
  options: {
    readySucceeds?: boolean
    heldInput?: Record<string, string>
    /** Commands after the three terminal tabs a, b and c. */
    more?: (model: WorkspaceLayoutModel) => Parameters<typeof build>[1]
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
      focusWindow: () => true,
      requestRelease: async (windowKey, request) => {
        releases.push({ windowKey, ...(request.tabIds ? { tabIds: request.tabIds } : {}) })
        observe('quiesce')
        return { transferId: request.transferId, heldInput: options.heldInput ?? {} }
      },
      notifyReleaseAborted: () => {},
      broadcastChanged: () => observe('broadcast'),
      sendMoved: () => {},
      sendMoveFailed: () => {},
      getBounds: () => null,
      listRegisteredWindowKeys: () => [...live]
    },
    ptys: {
      movePtyToWindow: (ptyId, to, text) => {
        holders.set(ptyId, to)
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
      readWorkspace: (ws) => (ws === WS_ID ? model.workspaces[WS] : undefined),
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
      getMembershipInput: () => ({ rows: [wt(WS, REPO)] }),
      getRestoreCatalogSnapshot: () => ({
        registeredProjects: new Set([projectIdentityOf(HOST, REPO)]),
        existingFolderWorkspaces: new Set()
      }),
      hasProject: () => true,
      findWorkspaceRow: () => ({ exists: true, isArchived: false }),
      getMainActiveWorkspace: () => ({ hostId: HOST, workspaceKey: WS }),
      getMainActiveRepoId: () => REPO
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
  /** J1/J2/J3: shares cover each group once; every bound PTY is held by its tab's window. */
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
  return {
    service,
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

describe('tab windows (stage 2 §11 file 3)', () => {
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

  it('pops out a file open in two groups: the other same-kind tab closes into it (S10)', async () => {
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

  it('a split beside a claimed group joins its tab window (S7)', async () => {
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

  it('a workspace move leaves the PTYs of claimed groups in their tab window (N5)', async () => {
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

    // Closing the tab window now returns its tab to main, into its origin strip (N4/N5).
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
    // W20: a workspace gone from a loaded layout drops its group claims.
    h.removeWorkspace()
    h.service.groups.noteLayoutCommitted()
    await h.service.waitForOwnershipSettled()
    expect(h.service.claimsSnapshot().claims).toEqual([])
  })

  it('routes tab, pane and browser-page readers to the tab window (census R4)', async () => {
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
})
