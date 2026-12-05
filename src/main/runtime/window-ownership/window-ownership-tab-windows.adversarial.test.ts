// Adversarial tests against PR #57342 (multi-window stage 2 T1c core).
import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  projectIdentityOf,
  workspaceIdentityOf,
  type WindowClaim
} from '../../../shared/window-ownership/window-claims'
import type {
  OwnershipReleaseRequest,
  OwnershipReleaseResponse
} from '../../../shared/window-ownership/window-ownership-contracts'
import { persisted, wt } from '../../../shared/window-ownership/window-ownership.test-fixture'
import {
  build,
  testContext,
  WS
} from '../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import { applyLayoutCommand } from '../../../shared/workspace-layout/workspace-layout-commands'
import type { LayoutCommand } from '../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceLayoutModel } from '../../../shared/workspace-layout/workspace-layout-model'
import '../../../shared/workspace-layout/persistence/workspace-layout-save'
import { WindowOwnershipService } from './window-ownership'
import type { WindowOwnershipPorts } from './window-ownership-ports'

const HOST = LOCAL_EXECUTION_HOST_ID
const WS_ID = workspaceIdentityOf(HOST, WS)
const REPO = WS.split('::')[0]!

type PendingRelease = {
  readonly windowKey: string
  readonly request: OwnershipReleaseRequest
  readonly answer: (response: OwnershipReleaseResponse | null) => void
}

type PendingReady = {
  readonly windowKey: string
  readonly resolve: (ready: boolean) => void
}

const tick = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) {
    await Promise.resolve()
  }
}

const answer = (pending: PendingRelease, heldInput: Record<string, string> = {}): void =>
  pending.answer({ transferId: pending.request.transferId, heldInput })

function harness(
  options: {
    more?: (model: WorkspaceLayoutModel) => Parameters<typeof build>[1]
    layoutPresent?: boolean
    hasPartition?: boolean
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
  let layoutPresent = options.layoutPresent ?? true
  let hasPartition = options.hasPartition ?? true
  let releaseMode: 'auto' | 'manual' = 'auto'
  let readyMode: 'auto' | 'manual' = 'auto'
  const live = new Set<string>([MAIN_WINDOW_KEY])
  const ready = new Set<string>([MAIN_WINDOW_KEY])
  const holders = new Map<string, string>()
  const writtenHeld: { ptyId: string; to: string; text: string }[] = []
  const pendingReleases: PendingRelease[] = []
  const pendingReadies: PendingReady[] = []
  const aborts: { windowKey: string; transferId: string }[] = []
  const opened: string[] = []
  const destroyed: string[] = []
  const closed: string[] = []
  const focused: string[] = []
  const releaseRequests: { windowKey: string; tabIds?: readonly string[] }[] = []

  const ports: WindowOwnershipPorts = {
    windows: {
      isLive: (key) => live.has(key),
      isReady: (key) => live.has(key) && ready.has(key),
      openWindow: (req) => {
        opened.push(req.windowKey)
        live.add(req.windowKey)
        if (readyMode === 'auto') {
          ready.add(req.windowKey)
        }
        return true
      },
      waitUntilReady: (key) => {
        if (live.has(key) && ready.has(key)) {
          return Promise.resolve(true)
        }
        if (readyMode === 'auto') {
          return Promise.resolve(false)
        }
        return new Promise((resolve) => {
          pendingReadies.push({
            windowKey: key,
            resolve: (ok) => {
              if (ok && live.has(key)) {
                ready.add(key)
              }
              resolve(ok)
            }
          })
        })
      },
      destroyWindow: (key) => {
        destroyed.push(key)
        live.delete(key)
        ready.delete(key)
      },
      closeWindow: (key) => {
        closed.push(key)
        live.delete(key)
        ready.delete(key)
      },
      focusWindow: (key) => {
        focused.push(key)
        return live.has(key)
      },
      requestRelease: (windowKey, request) => {
        releaseRequests.push({ windowKey, ...(request.tabIds ? { tabIds: request.tabIds } : {}) })
        if (releaseMode === 'auto') {
          return Promise.resolve({ transferId: request.transferId, heldInput: {} })
        }
        return new Promise((resolve) => {
          pendingReleases.push({ windowKey, request, answer: resolve })
        })
      },
      notifyReleaseAborted: (windowKey, transferId) => {
        aborts.push({ windowKey, transferId })
      },
      broadcastChanged: () => {},
      sendMoved: () => {},
      sendMoveFailed: () => {},
      getBounds: () => null,
      listRegisteredWindowKeys: () => [...live]
    },
    ptys: {
      movePtyToWindow: (ptyId, to, text) => {
        if (to !== MAIN_WINDOW_KEY && !live.has(to)) {
          return false
        }
        holders.set(ptyId, to)
        if (text) {
          writtenHeld.push({ ptyId, to, text })
        }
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
      publishOwnerChange: () => {},
      readWorkspace: (ws) => (layoutPresent && ws === WS_ID ? model.workspaces[WS] : undefined),
      hasLayoutPartition: (ws) => hasPartition && ws === WS_ID,
      applyInCommit: async (_ws, command, commit, visibility) => {
        const applied = applyLayoutCommand(model, command, { ...context, visibility })
        if (!applied.ok) {
          return { ok: false, code: applied.code }
        }
        model = applied.model
        commit(applied.result, model.workspaces[WS])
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

  const service = new WindowOwnershipService(ports)
  service.groups.resolveLayoutWorkspace = () => WS_ID

  const layout = () => model.workspaces[WS]!
  const groupOf = (tabId: string) => layout().groups.find((g) => g.tabOrder.includes(tabId))?.id
  const mutateLayout = (command: LayoutCommand) => {
    const applied = applyLayoutCommand(model, command, context)
    if (!applied.ok) {
      throw new Error(`${command.type} failed: ${applied.code}`)
    }
    model = applied.model
    return applied.result
  }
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

  /** J1/J2/J3 + live-window liveness: every claim belongs to a live window, groups partition once, PTY holders agree. */
  const violations = (): string[] => {
    const out: string[] = []
    const { claims } = service.claimsSnapshot()
    for (const entry of claims) {
      if (!live.has(entry.windowKey)) {
        out.push(`dead window ${entry.windowKey} still holds claims`)
      }
      for (const claim of entry.claims) {
        if (claim.kind === 'group' && layoutPresent) {
          if (!layout().groups.some((g) => g.id === claim.groupId)) {
            out.push(`stale group claim ${claim.groupId} on ${entry.windowKey}`)
          }
        }
      }
    }
    for (const key of live) {
      if (key !== MAIN_WINDOW_KEY && !claims.some((e) => e.windowKey === key)) {
        out.push(`live window ${key} has no claims`)
      }
    }
    if (layoutPresent) {
      const windows = [MAIN_WINDOW_KEY, ...claims.map((e) => e.windowKey)]
      const drawn = windows.flatMap((key) => {
        const share = service.shareOf(key, WS_ID)
        if (share.kind === 'all') {
          return layout().groups.map((g) => g.id)
        }
        return share.kind === 'groups' ? [...share.groupIds] : []
      })
      const expected = layout()
        .groups.map((g) => g.id)
        .sort()
      if (JSON.stringify([...drawn].sort()) !== JSON.stringify(expected)) {
        out.push(
          `J1/J2 share mismatch: drawn=${JSON.stringify(drawn)} expected=${JSON.stringify(expected)}`
        )
      }
    }
    for (const [ptyId, holder] of holders) {
      const owner = service.groups.ownerOfPty(ptyId)
      if (owner !== holder) {
        out.push(`J3: ${ptyId} holder=${holder} but ownerOfPty=${owner}`)
      }
    }
    return out
  }

  return {
    service,
    a,
    b,
    c,
    extraTabIds: extra?.results.map((r) => r.tabId) ?? [],
    live,
    ready,
    holders,
    writtenHeld,
    pendingReleases,
    pendingReadies,
    aborts,
    opened,
    destroyed,
    closed,
    focused,
    releaseRequests,
    layout,
    groupOf,
    mutateLayout,
    popOut,
    violations,
    setLayoutPresent: (v: boolean) => {
      layoutPresent = v
    },
    setHasPartition: (v: boolean) => {
      hasPartition = v
    },
    manualRelease: () => {
      releaseMode = 'manual'
    },
    autoRelease: () => {
      releaseMode = 'auto'
    },
    manualReady: () => {
      readyMode = 'manual'
    },
    autoReady: () => {
      readyMode = 'auto'
    }
  }
}

describe('T1c adversarial: races', () => {
  it('R-1: popping out multiple tabs while one closes mid-transfer must not leave an unfocused zombie window', async () => {
    const h = harness()
    h.service.bindPty('pty-a', WS_ID, h.a)
    h.service.bindPty('pty-b', WS_ID, h.b)
    h.manualReady()

    const move = h.service.groups.moveTabs(
      { hostId: HOST, workspaceKey: WS, tabIds: [h.a, h.b], target: 'new-window' },
      { cause: 'user' }
    )
    await tick()
    expect(h.pendingReadies).toHaveLength(1)

    // Tab b closes while the new tab window is still booting.
    h.mutateLayout({ type: 'closeTabs', workspace: WS, tabIds: [h.b] })
    h.pendingReadies[0]!.resolve(true)

    const result = await move
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(h.focused).toContain(result.windowKey)
      expect(h.service.groups.ownerOfTab(WS_ID, h.a)).toBe(result.windowKey)
    }
    expect(h.violations()).toEqual([])
  })

  it('R-2: popping out a single tab while that same tab closes mid-transfer cleans up the new window and aborts quiesce', async () => {
    const h = harness()
    h.service.bindPty('pty-b', WS_ID, h.b)
    h.manualRelease()

    const move = h.service.groups.claimTab(
      { kind: 'tab', hostId: HOST, workspaceKey: WS, tabId: h.b },
      'new-window',
      { cause: 'user' }
    )
    await tick()
    expect(h.pendingReleases).toHaveLength(1)

    h.mutateLayout({ type: 'closeTabs', workspace: WS, tabIds: [h.b] })
    answer(h.pendingReleases[0]!)

    const result = await move
    expect(result).toEqual({ ok: false, code: 'commit_failed' })
    expect(h.destroyed).toEqual(h.opened)
    expect(h.aborts).toHaveLength(1)
    expect(h.service.claimsSnapshot().claims).toEqual([])
    expect(h.violations()).toEqual([])
  })

  it('R-3: release (move back) arriving while claimTab/moveTabs is mid-quiesce must not interleave or bypass main quiesce', async () => {
    const h = harness()
    h.service.bindPty('pty-a', WS_ID, h.a)
    h.service.bindPty('pty-b', WS_ID, h.b)
    const tabWin = await h.popOut(h.b)
    h.releaseRequests.length = 0
    h.manualRelease()

    // Start popping tab b out from tabWin into a second window; pause during quiesce of tabWin.
    const popSecond = h.service.groups.claimTab(
      { kind: 'tab', hostId: HOST, workspaceKey: WS, tabId: h.b },
      'new-window',
      { cause: 'user' }
    )
    await tick()
    expect(h.pendingReleases).toHaveLength(1)
    expect(h.pendingReleases[0]!.windowKey).toBe(tabWin)

    // Move back (release) fires while popSecond holds the workspace transfer lock.
    const releaseBack = h.service.release(tabWin)
    await tick()

    // Release must not start a concurrent quiesce/commit while popSecond holds the workspace lock.
    expect(h.pendingReleases).toHaveLength(1)

    answer(h.pendingReleases[0]!)
    await tick()
    for (const p of h.pendingReleases.slice(1)) {
      answer(p)
    }
    await popSecond
    await releaseBack
    expect(h.violations()).toEqual([])
  })

  it('R-4: moveTabs called while a move-back release is mid-quiesce is refused busy', async () => {
    const h = harness()
    const tabWin = await h.popOut(h.b)
    h.manualRelease()

    const releaseBack = h.service.release(tabWin)
    await tick()
    expect(h.pendingReleases).toHaveLength(1)

    const concurrent = await h.service.groups.moveTabs(
      { hostId: HOST, workspaceKey: WS, tabIds: [h.a], target: { windowKey: tabWin } },
      { cause: 'user' }
    )
    expect(concurrent).toEqual({ ok: false, code: 'busy' })

    answer(h.pendingReleases[0]!)
    await releaseBack
    expect(h.layout().groups.map((g) => g.tabOrder)).toEqual([[h.a, h.b, h.c]])
    expect(h.violations()).toEqual([])
  })

  it('R-5: closing the last tab of a tab window while release is mid-quiesce must still drop its claim', async () => {
    const h = harness()
    const tabWin = await h.popOut(h.b)
    h.manualRelease()

    const releaseBack = h.service.release(tabWin)
    await tick()
    expect(h.pendingReleases).toHaveLength(1)

    // Tab b closes while release is quiescing tabWin; noteLayoutCommitted skips transferring ws.
    h.mutateLayout({ type: 'closeTabs', workspace: WS, tabIds: [h.b] })
    h.service.groups.noteLayoutCommitted()
    answer(h.pendingReleases[0]!)
    await releaseBack
    await h.service.waitForOwnershipSettled()

    expect(h.service.claimsSnapshot().claims).toEqual([])
    expect(h.violations()).toEqual([])
  })

  it('R-6: creating a new tab in a closing tab window during quiesce must not leave it stranded in the dead window', async () => {
    const h = harness()
    const tabWin = await h.popOut(h.b)
    const tabGroup = h.groupOf(h.b)!
    h.manualRelease()

    const closing = h.service.handleWindowClosing(tabWin, null)
    await tick()
    expect(h.pendingReleases).toHaveLength(1)

    // A new tab lands in tabWin's group while handleWindowClosing is awaiting quiesce.
    const added = h.mutateLayout({
      type: 'createTerminalTab',
      workspace: WS,
      groupId: tabGroup
    }).tabId!
    answer(h.pendingReleases[0]!)
    await closing
    // Simulate the OS destroying the closed window.
    h.live.delete(tabWin)
    h.ready.delete(tabWin)

    expect(h.service.claimsSnapshot().claims).toEqual([])
    expect(h.service.groups.ownerOfTab(WS_ID, added)).toBe(MAIN_WINDOW_KEY)
    expect(h.violations()).toEqual([])
  })
})

describe('T1c adversarial: window closing mid-transfer', () => {
  it('C-1: new target tab window closing during quiesce (no bound PTY) must not leave a zombie claim', async () => {
    const h = harness()
    h.manualRelease()

    const move = h.service.groups.claimTab(
      { kind: 'tab', hostId: HOST, workspaceKey: WS, tabId: h.b },
      'new-window',
      { cause: 'user' }
    )
    await tick()
    expect(h.pendingReleases).toHaveLength(1)
    const targetWin = h.opened[0]!

    // Target window dies mid-quiesce before any claim was committed to it.
    h.live.delete(targetWin)
    h.ready.delete(targetWin)
    await h.service.handleWindowUnregistered(targetWin)

    answer(h.pendingReleases[0]!)
    const result = await move

    expect(result.ok).toBe(false)
    expect(h.service.claimsSnapshot().claims).toEqual([])
    expect(h.layout().groups.map((g) => g.tabOrder)).toEqual([[h.a, h.b, h.c]])
    expect(h.violations()).toEqual([])
  })

  it('C-2: new target tab window closing during quiesce (with bound PTY) must not leave a stray split in main', async () => {
    const h = harness()
    h.service.bindPty('pty-b', WS_ID, h.b)
    h.manualRelease()

    const move = h.service.groups.claimTab(
      { kind: 'tab', hostId: HOST, workspaceKey: WS, tabId: h.b },
      'new-window',
      { cause: 'user' }
    )
    await tick()
    const targetWin = h.opened[0]!

    h.live.delete(targetWin)
    h.ready.delete(targetWin)
    await h.service.handleWindowUnregistered(targetWin)

    answer(h.pendingReleases[0]!)
    const result = await move

    expect(result.ok).toBe(false)
    // Failed pop-out must leave the shared layout untouched (no stray split group).
    expect(h.layout().groups.map((g) => g.tabOrder)).toEqual([[h.a, h.b, h.c]])
    expect(h.holders.get('pty-b')).toBe(MAIN_WINDOW_KEY)
    expect(h.violations()).toEqual([])
  })

  it('C-3: existing target tab window dying mid-quiesce of cross-owner moveTab must not desync layout and PTY holder (J3)', async () => {
    const h = harness()
    h.service.bindPty('pty-a', WS_ID, h.a)
    const tabWin = await h.popOut(h.b)
    const targetGroup = h.groupOf(h.b)!
    h.manualRelease()

    const moved = h.service.groups.routeLayoutCommand({
      type: 'moveTab',
      workspace: WS,
      tabId: h.a,
      toGroupId: targetGroup,
      index: 1
    })
    expect(moved).not.toBeNull()
    await tick()
    expect(h.pendingReleases).toHaveLength(1)

    // Target tab window dies before handleWindowUnregistered runs.
    h.live.delete(tabWin)
    h.ready.delete(tabWin)

    answer(h.pendingReleases[0]!)
    await moved

    // Tab a must not end up in tabWin's group while main still holds pty-a.
    expect(h.holders.get('pty-a')).toBe(h.service.groups.ownerOfPty('pty-a'))
  })
})

describe('T1c adversarial: nested returns (N4/N5)', () => {
  it('N-1: three-level nesting (project W2 -> workspace W3 -> tab T4): closing W3 then T4 returns tab and PTY to W2', async () => {
    const h = harness()
    h.service.bindPty('pty-a', WS_ID, h.a)
    h.service.bindPty('pty-b', WS_ID, h.b)
    const projClaim: WindowClaim = { kind: 'project', hostId: HOST, repoId: REPO }
    const wsClaim: WindowClaim = { kind: 'workspace', hostId: HOST, workspaceKey: WS }

    const projRes = await h.service.claim(projClaim, 'new-window', { cause: 'user' })
    expect(projRes.ok).toBe(true)
    const w2 = projRes.ok ? projRes.windowKey : ''

    const wsRes = await h.service.claim(wsClaim, 'new-window', { cause: 'user' })
    expect(wsRes.ok).toBe(true)
    const w3 = wsRes.ok ? wsRes.windowKey : ''

    const t4 = await h.popOut(h.b)
    expect(h.holders.get('pty-a')).toBe(w3)
    expect(h.holders.get('pty-b')).toBe(t4)

    // Close W3: workspace returns to project window W2; T4 stays untouched.
    await h.service.handleWindowClosing(w3, null)
    h.live.delete(w3)
    expect(h.service.ownerOf(WS_ID)).toBe(w2)
    expect(h.holders.get('pty-a')).toBe(w2)
    expect(h.holders.get('pty-b')).toBe(t4)
    expect(h.violations()).toEqual([])

    // Close T4: tab b merges back into its origin strip in W2, and pty-b moves to W2.
    await h.service.handleWindowClosing(t4, null)
    h.live.delete(t4)
    expect(h.layout().groups.map((g) => g.tabOrder)).toEqual([[h.a, h.b, h.c]])
    expect(h.holders.get('pty-b')).toBe(w2)
    expect(h.service.groups.ownerOfTab(WS_ID, h.b)).toBe(w2)
    expect(h.violations()).toEqual([])
  })

  it('N-2: moving all tabs of a split tab window back in reverse group order must preserve its splits (S8)', async () => {
    const h = harness()
    await h.popOut(h.b)
    const gB = h.groupOf(h.b)!
    // Build a split inside tabWin (S7): now tabWin holds two groups [gB, gC].
    const splitRes = await h.service.groups.routeLayoutCommand({
      type: 'createTerminalTab',
      workspace: WS,
      tabId: 'tab-d',
      groupId: 'gC',
      split: { besideGroupId: gB, direction: 'down' }
    })
    expect(splitRes).toMatchObject({ ok: true })
    const treeBefore = structuredClone(h.layout().groupLayout)

    // Move back naming gC's tab before gB's tab.
    const moved = await h.service.groups.moveTabs(
      {
        hostId: HOST,
        workspaceKey: WS,
        tabIds: ['tab-d', h.b],
        target: { windowKey: MAIN_WINDOW_KEY }
      },
      { cause: 'user' }
    )
    expect(moved.ok).toBe(true)
    // S8: a tab window with splits returns its groups as splits with their tree intact, not merged into origin.
    expect(h.layout().groups).toHaveLength(3)
    expect(h.layout().groupLayout).toEqual(treeBefore)
    expect(h.violations()).toEqual([])
  })

  it('N-3: workspace window W3 closing while moveTabs targets W3 must report the actual receiver windowKey', async () => {
    const h = harness()
    const wsClaim: WindowClaim = { kind: 'workspace', hostId: HOST, workspaceKey: WS }
    const wsRes = await h.service.claim(wsClaim, 'new-window', { cause: 'user' })
    const w3 = wsRes.ok ? wsRes.windowKey : ''
    await h.popOut(h.b)
    h.manualRelease()

    const move = h.service.groups.moveTabs(
      { hostId: HOST, workspaceKey: WS, tabIds: [h.b], target: { windowKey: w3 } },
      { cause: 'user' }
    )
    await tick()
    expect(h.pendingReleases).toHaveLength(1)

    // W3 dies mid-quiesce and returns WS to main.
    h.live.delete(w3)
    await h.service.handleWindowUnregistered(w3)
    expect(h.service.ownerOf(WS_ID)).toBe(MAIN_WINDOW_KEY)

    answer(h.pendingReleases[0]!)
    const result = await move

    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.windowKey).toBe(MAIN_WINDOW_KEY)
    }
    expect(h.violations()).toEqual([])
  })
})

describe('T1c adversarial: restore when layout arrives late', () => {
  it('L-1: before a late layout arrives, reserve keeps main share empty instead of all (§8 step 2)', async () => {
    const h = harness({ layoutPresent: false, hasPartition: false })
    const claim: WindowClaim = {
      kind: 'group',
      hostId: HOST,
      workspaceKey: WS,
      groupId: 'restored-group'
    }

    await h.service.beginRestore(Promise.resolve([persisted('tab-window', 'tab', [claim])]))

    // Main must not be told it owns 'all' groups while a group claim is reserved on this workspace.
    expect(h.service.shareOf(MAIN_WINDOW_KEY, WS_ID)).toEqual({
      kind: 'groups',
      groupIds: new Set()
    })
  })

  it('L-2: PTY bound before a restored workspace layout arrives late must move to the tab window once the layout arrives (J3)', async () => {
    const h = harness({ layoutPresent: false, hasPartition: false })
    const tabGroup = h.layout().groups[0]!.id
    // Split b into its own group in the delayed layout that will arrive later.
    const splitRes = h.mutateLayout({
      type: 'splitGroup',
      workspace: WS,
      tabId: h.b,
      besideGroupId: tabGroup,
      direction: 'right'
    })
    const restoredGroupId = splitRes.groupId!
    const claim: WindowClaim = {
      kind: 'group',
      hostId: HOST,
      workspaceKey: WS,
      groupId: restoredGroupId
    }

    await h.service.beginRestore(Promise.resolve([persisted('tab-window', 'tab', [claim])]))
    // PTY adopted at startup before the remote/delayed layout partition arrives.
    h.service.bindPty('pty-b', WS_ID, h.b)
    h.live.add('tab-window')
    h.ready.add('tab-window')
    h.service.syncWindowPtyHolders('tab-window')
    await h.service.finishRestore(new Set(['tab-window']))
    await h.service.waitForOwnershipSettled()

    // Layout finally arrives late.
    h.setLayoutPresent(true)
    h.setHasPartition(true)
    h.service.groups.noteLayoutCommitted()
    await h.service.waitForOwnershipSettled()

    expect(h.service.groups.ownerOfPty('pty-b')).toBe('tab-window')
    expect(h.holders.get('pty-b')).toBe('tab-window')
    expect(h.violations()).toEqual([])
  })

  it('L-3: claim reserved while layout partition is absent survives finishRestore and prunes when layout arrives without its group', async () => {
    const h = harness({ layoutPresent: false, hasPartition: false })
    const claim: WindowClaim = {
      kind: 'group',
      hostId: HOST,
      workspaceKey: WS,
      groupId: 'missing-group'
    }

    await h.service.beginRestore(Promise.resolve([persisted('tab-window', 'tab', [claim])]))
    h.live.add('tab-window')
    h.ready.add('tab-window')
    await h.service.finishRestore(new Set(['tab-window']))
    await h.service.waitForOwnershipSettled()

    // Still reserved while partition has not arrived yet.
    expect(h.service.claimsSnapshot().claims.map((e) => e.windowKey)).toEqual(['tab-window'])

    // Partition arrives without missing-group: claim drops and tab-window closes.
    h.setLayoutPresent(true)
    h.setHasPartition(true)
    h.service.groups.noteLayoutCommitted()
    await h.service.waitForOwnershipSettled()

    expect(h.service.claimsSnapshot().claims).toEqual([])
    expect(h.closed).toEqual(['tab-window'])
    expect(h.violations()).toEqual([])
  })
})
