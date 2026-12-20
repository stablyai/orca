import { describe, expect, it, vi } from 'vitest'
import { botsRootFolder } from '../../bots/bot-home'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { createRuntimeWindowOwnershipCatalog } from './runtime-window-ownership-catalog'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  projectIdentityOf,
  workspaceIdentityOf,
  type BotWindowClaim,
  type WindowClaim,
  type WindowOwnershipPayload,
  type WorkspaceWindowClaim
} from '../../../shared/window-ownership/window-claims'
import {
  pruneRestoredWindowClaims,
  type PersistedOwnershipWindowRecord
} from '../../../shared/window-ownership/window-claim-restore'
import { deduplicateBatchWorkspaceClaims } from '../../../shared/window-ownership/window-claim-batch-mutations'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { Worktree } from '../../../shared/worktree/types'
import type { WorktreeLineage } from '../../../shared/worktree/lineage-types'
import { lineageEdge } from '../../../shared/window-ownership/window-ownership.test-fixture'
import { WindowOwnershipService } from './window-ownership'
import type { WindowOwnershipPorts } from './window-ownership-ports'

const HOST: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
const REPO_A = 'repo-a'
const REPO_B = 'repo-b'
const WS_1 = `${REPO_A}::/work/a1`
const WS_2 = `${REPO_A}::/work/a2`
const WS_3 = `${REPO_B}::/work/b1`
const WS_CHILD = `${REPO_A}::/work/a1-child`
const BOT_1_HOME = folderWorkspaceKey('fw-bot-1')
const BOT_2_HOME = folderWorkspaceKey('fw-bot-2')
const BOT_1_WORKER = `${REPO_A}::/work/bot1-worker`

function makeRow(id: string, repoId: string, overrides: Partial<Worktree> = {}): Worktree {
  return {
    id,
    repoId,
    hostId: HOST,
    instanceId: `inst-${id}`,
    path: id.split('::')[1] ?? `/work/${id}`,
    head: 'abc123',
    branch: 'refs/heads/main',
    isBare: false,
    isMainWorktree: false,
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedLinearIssue: null,
    linkedPR: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    ...overrides
  }
}

function makeHarness(options?: {
  rows?: Worktree[]
  lineageById?: Record<string, WorktreeLineage>
  bots?: readonly { botId: string; homeKey: string }[]
}) {
  const ws1Row = makeRow(WS_1, REPO_A)
  const ws2Row = makeRow(WS_2, REPO_A)
  const ws3Row = makeRow(WS_3, REPO_B)
  const wsChildRow = makeRow(WS_CHILD, REPO_A)
  const rows = options?.rows ?? [ws1Row, ws2Row, ws3Row, wsChildRow]
  const lineageById = options?.lineageById ?? {
    [WS_CHILD]: lineageEdge(wsChildRow, ws1Row)
  }
  const bots = options?.bots ?? [
    { botId: 'bot-1', homeKey: BOT_1_HOME },
    { botId: 'bot-2', homeKey: BOT_2_HOME }
  ]
  const botHomeSet = new Set(bots.map((b) => b.homeKey))
  const liveWindows = new Set<string>([MAIN_WINDOW_KEY])
  const readyWindows = new Set<string>([MAIN_WINDOW_KEY])
  const closedWindows: string[] = []
  const openedWindows: { kind: string; windowKey: string; claims?: readonly WindowClaim[] }[] = []
  let mainReopenCount = 0
  const persisted = new Map<string, WindowOwnershipPayload>()
  const ptyHolders = new Map<string, string>()

  const ports: WindowOwnershipPorts = {
    windows: {
      isLive: (key) => liveWindows.has(key),
      isReady: (key) => readyWindows.has(key),
      openWindow: (req) => {
        openedWindows.push({ kind: req.kind, windowKey: req.windowKey, claims: req.claims })
        liveWindows.add(req.windowKey)
        readyWindows.add(req.windowKey)
        return true
      },
      openMainWindow: () => {
        mainReopenCount += 1
        liveWindows.add(MAIN_WINDOW_KEY)
        readyWindows.add(MAIN_WINDOW_KEY)
        return true
      },
      waitUntilReady: async (key) => readyWindows.has(key),
      destroyWindow: (key) => {
        liveWindows.delete(key)
        readyWindows.delete(key)
      },
      closeWindow: (key) => {
        closedWindows.push(key)
        liveWindows.delete(key)
        readyWindows.delete(key)
      },
      focusWindow: () => true,
      requestRelease: async (_key, req) => ({ transferId: req.transferId, heldInput: {} }),
      notifyReleaseAborted: () => {},
      broadcastChanged: () => {},
      sendMoved: () => {},
      sendMoveFailed: () => {},
      getBounds: () => null,
      listRegisteredWindowKeys: () => [...liveWindows]
    },
    ptys: {
      movePtyToWindow: (ptyId, targetKey) => {
        ptyHolders.set(ptyId, targetKey)
        return true
      },
      bindPtyToWindow: (ptyId, ownerKey) => {
        ptyHolders.set(ptyId, ownerKey)
      },
      clearPtyHolder: (ptyId) => {
        ptyHolders.delete(ptyId)
      }
    },
    layout: {
      publishOwnerChange: () => {}
    },
    persistence: {
      setWindowPayload: (key, payload) => {
        persisted.set(key, payload)
      },
      clearWindowPayload: (key) => {
        persisted.delete(key)
      }
    },
    catalog: {
      getMembershipInput: () => ({ rows, lineageById }),
      getRestoreCatalogSnapshot: () => ({
        registeredProjects: new Set([
          projectIdentityOf(HOST, REPO_A),
          projectIdentityOf(HOST, REPO_B)
        ]),
        existingFolderWorkspaces: new Set(bots.map((b) => workspaceIdentityOf(HOST, b.homeKey))),
        existingBotIdsByHome: new Map(
          bots.map((b) => [workspaceIdentityOf(HOST, b.homeKey), b.botId])
        )
      }),
      hasProject: (_hostId, repoId) => repoId === REPO_A || repoId === REPO_B,
      hasBot: (_hostId, homeKey, botId) =>
        bots.some((b) => b.homeKey === homeKey && b.botId === botId),
      isBotHome: (_hostId, wsKey) => botHomeSet.has(wsKey),
      findWorkspaceRow: (_hostId, wsKey) => {
        const found = rows.find((r) => r.id === wsKey)
        if (!found) {
          return { exists: false, isArchived: false }
        }
        return { exists: true, isArchived: found.isArchived, instanceId: found.instanceId }
      },
      getMainActiveWorkspace: () => null,
      getMainActiveRepoId: () => null,
      describeClaimTitle: (claim) =>
        claim.kind === 'workspace'
          ? (claim.workspaceKey.split('/').at(-1) ?? claim.workspaceKey)
          : claim.kind === 'bot'
            ? claim.botId
            : claim.kind === 'project'
              ? claim.repoId
              : claim.groupId
    }
  }

  return {
    service: new WindowOwnershipService(ports),
    rows,
    liveWindows,
    readyWindows,
    getMainReopenCount: () => mainReopenCount,
    closedWindows,
    openedWindows,
    persisted,
    ptyHolders
  }
}

const wsClaim = (workspaceKey: string): WorkspaceWindowClaim => ({
  kind: 'workspace',
  hostId: HOST,
  workspaceKey
})

const botClaim = (botId: string, homeWorkspaceKey: string): BotWindowClaim => ({
  kind: 'bot',
  hostId: HOST,
  homeWorkspaceKey,
  botId
})

describe('multi-claim windows', () => {
  it('commits multiple workspaces into one workspace window atomically and moves their PTYs + children', async () => {
    const { service, openedWindows, persisted, ptyHolders } = makeHarness()
    service.bindPty('pty-1', workspaceIdentityOf(HOST, WS_1))
    service.bindPty('pty-child', workspaceIdentityOf(HOST, WS_CHILD))
    service.bindPty('pty-3', workspaceIdentityOf(HOST, WS_3))

    const result = await service.claimBatch(
      [wsClaim(WS_1), wsClaim(WS_2), wsClaim(WS_3)],
      'new-window',
      { cause: 'user' }
    )
    expect(result.ok).toBe(true)
    if (!result.ok) {
      return
    }
    const winKey = result.windowKey
    expect(openedWindows).toHaveLength(1)
    expect(openedWindows[0].kind).toBe('workspace')
    expect(service.ownerOf(workspaceIdentityOf(HOST, WS_1))).toBe(winKey)
    expect(service.ownerOf(workspaceIdentityOf(HOST, WS_2))).toBe(winKey)
    expect(service.ownerOf(workspaceIdentityOf(HOST, WS_3))).toBe(winKey)
    expect(service.ownerOf(workspaceIdentityOf(HOST, WS_CHILD))).toBe(winKey)
    expect(ptyHolders.get('pty-1')).toBe(winKey)
    expect(ptyHolders.get('pty-child')).toBe(winKey)
    expect(ptyHolders.get('pty-3')).toBe(winKey)
    expect(persisted.get(winKey)?.claims).toHaveLength(3)
    expect(service.describeWindowTitle(winKey)).toBe('a1, a2, b1')
    expect(service.describeAllWindowTitles().get(winKey)).toBe('a1, a2, b1')
    expect(service.listWindows().windows.find((w) => w.windowKey === winKey)?.title).toBe(
      'a1, a2, b1'
    )
  })

  it('gathers items already in other windows and closes source windows left empty while keeping non-empty ones open', async () => {
    const { service, closedWindows } = makeHarness()
    const solo = await service.claim(wsClaim(WS_2), 'new-window', { cause: 'user' })
    expect(solo.ok).toBe(true)
    if (!solo.ok) {
      return
    }
    const pair = await service.claimBatch([wsClaim(WS_1), wsClaim(WS_3)], 'new-window', {
      cause: 'user'
    })
    expect(pair.ok).toBe(true)
    if (!pair.ok) {
      return
    }

    // Gather WS_2 (sole claim of `solo`) and WS_3 (one of two claims in `pair`) into a new window.
    const gathered = await service.claimBatch([wsClaim(WS_2), wsClaim(WS_3)], 'new-window', {
      cause: 'user'
    })
    expect(gathered.ok).toBe(true)
    if (!gathered.ok) {
      return
    }

    expect(closedWindows).toEqual([solo.windowKey])
    expect(service.ownerOf(workspaceIdentityOf(HOST, WS_2))).toBe(gathered.windowKey)
    expect(service.ownerOf(workspaceIdentityOf(HOST, WS_3))).toBe(gathered.windowKey)
    // `pair` still holds WS_1 (and its child) and stays open.
    expect(service.ownerOf(workspaceIdentityOf(HOST, WS_1))).toBe(pair.windowKey)
    expect(service.ownerOf(workspaceIdentityOf(HOST, WS_CHILD))).toBe(pair.windowKey)
    expect(
      service.claimsSnapshot().claims.find((e) => e.windowKey === pair.windowKey)?.claims
    ).toEqual([{ ...wsClaim(WS_1), instanceId: `inst-${WS_1}` }])
  })

  it('deduplicates subsumed lineage children and drops a child override claim when parent + child are both selected', async () => {
    const harness = makeHarness()
    const { service, closedWindows, rows } = harness

    // Pure dedup check.
    const parentRow = rows.find((r) => r.id === WS_1)!
    const childRow = rows.find((r) => r.id === WS_CHILD)!
    const dedup = deduplicateBatchWorkspaceClaims(
      [wsClaim(WS_1), wsClaim(WS_CHILD), wsClaim(WS_2)],
      {
        rows,
        lineageById: { [WS_CHILD]: lineageEdge(childRow, parentRow) }
      }
    )
    expect(dedup.claims).toEqual([wsClaim(WS_1), wsClaim(WS_2)])
    expect(dedup.evictedClaims).toEqual([wsClaim(WS_CHILD)])

    // Child was previously popped out into its own window.
    const childOnly = await service.claim(wsClaim(WS_CHILD), 'new-window', { cause: 'user' })
    expect(childOnly.ok).toBe(true)
    if (!childOnly.ok) {
      return
    }

    // Selecting both parent + child gathers them into one window with only the parent claim stored.
    const combined = await service.claimBatch([wsClaim(WS_1), wsClaim(WS_CHILD)], 'new-window', {
      cause: 'user'
    })
    expect(combined.ok).toBe(true)
    if (!combined.ok) {
      return
    }
    expect(closedWindows).toEqual([childOnly.windowKey])
    const storedClaims = service
      .claimsSnapshot()
      .claims.find((e) => e.windowKey === combined.windowKey)?.claims
    expect(storedClaims).toEqual([{ ...wsClaim(WS_1), instanceId: `inst-${WS_1}` }])
    expect(service.ownerOf(workspaceIdentityOf(HOST, WS_1))).toBe(combined.windowKey)
    expect(service.ownerOf(workspaceIdentityOf(HOST, WS_CHILD))).toBe(combined.windowKey)
  })

  it('keeps a multi-claim window open while at least one claim remains, even when claims[0] leaves, and closes on the last drop', async () => {
    const { service, closedWindows } = makeHarness()
    const multi = await service.claimBatch([wsClaim(WS_1), wsClaim(WS_2)], 'new-window', {
      cause: 'user'
    })
    expect(multi.ok).toBe(true)
    if (!multi.ok) {
      return
    }

    // Release primary claim WS_1: window stays open with WS_2 promoted to claims[0].
    await service.release(multi.windowKey, wsClaim(WS_1))
    expect(closedWindows).toEqual([])
    expect(service.ownerOf(workspaceIdentityOf(HOST, WS_1))).toBe(MAIN_WINDOW_KEY)
    expect(service.ownerOf(workspaceIdentityOf(HOST, WS_2))).toBe(multi.windowKey)
    expect(
      service.claimsSnapshot().claims.find((e) => e.windowKey === multi.windowKey)?.claims
    ).toEqual([{ ...wsClaim(WS_2), instanceId: `inst-${WS_2}` }])

    // Release the final claim WS_2 via releaseItems: window closes.
    await service.releaseItems([wsClaim(WS_2)])
    expect(closedWindows).toEqual([multi.windowKey])
    expect(service.ownerOf(workspaceIdentityOf(HOST, WS_2))).toBe(MAIN_WINDOW_KEY)
  })

  it('commits multiple bots into one bot window, pulls workers, and keeps the window open while one bot remains', async () => {
    const bot1Home = makeRow(BOT_1_HOME, '')
    const bot2Home = makeRow(BOT_2_HOME, '')
    const bot1Worker = makeRow(BOT_1_WORKER, REPO_A)
    const rows = [bot1Home, bot2Home, bot1Worker]
    const { service, openedWindows, closedWindows } = makeHarness({
      rows,
      lineageById: { [BOT_1_WORKER]: lineageEdge(bot1Worker, bot1Home) }
    })

    const res = await service.claimBatch(
      [botClaim('bot-1', BOT_1_HOME), botClaim('bot-2', BOT_2_HOME)],
      'new-window',
      { cause: 'user' }
    )
    expect(res.ok).toBe(true)
    if (!res.ok) {
      return
    }
    expect(openedWindows).toHaveLength(1)
    expect(openedWindows[0].kind).toBe('bot')
    expect(service.ownerOf(workspaceIdentityOf(HOST, BOT_1_HOME))).toBe(res.windowKey)
    expect(service.ownerOf(workspaceIdentityOf(HOST, BOT_2_HOME))).toBe(res.windowKey)
    expect(service.ownerOf(workspaceIdentityOf(HOST, BOT_1_WORKER))).toBe(res.windowKey)
    expect(service.describeWindowTitle(res.windowKey)).toBe('bot-1, bot-2')
    expect(service.describeAllWindowTitles().get(res.windowKey)).toBe('bot-1, bot-2')
    expect(service.listWindows().windows.find((w) => w.windowKey === res.windowKey)?.title).toBe(
      'bot-1, bot-2'
    )

    await service.release(res.windowKey, botClaim('bot-1', BOT_1_HOME))
    expect(closedWindows).toEqual([])
    expect(service.ownerOf(workspaceIdentityOf(HOST, BOT_1_HOME))).toBe(MAIN_WINDOW_KEY)
    expect(service.ownerOf(workspaceIdentityOf(HOST, BOT_1_WORKER))).toBe(MAIN_WINDOW_KEY)
    expect(service.ownerOf(workspaceIdentityOf(HOST, BOT_2_HOME))).toBe(res.windowKey)
  })

  it('restores a multi-claim window on relaunch when claims[0] is gone, repairing activeWorkspace to the survivor, and prunes if all are gone', () => {
    const records: PersistedOwnershipWindowRecord[] = [
      {
        windowKey: 'win-ws',
        kind: 'workspace',
        payload: {
          v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
          claims: [wsClaim(WS_1), wsClaim(WS_2)],
          view: {
            activeWorkspace: { hostId: HOST, workspaceKey: WS_1 },
            activeRepoId: null
          }
        }
      },
      {
        windowKey: 'win-bot',
        kind: 'bot',
        payload: {
          v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
          claims: [botClaim('bot-1', BOT_1_HOME), botClaim('bot-2', BOT_2_HOME)],
          view: {
            activeWorkspace: { hostId: HOST, workspaceKey: BOT_1_HOME },
            activeRepoId: null
          }
        }
      },
      {
        windowKey: 'win-dead',
        kind: 'workspace',
        payload: {
          v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
          claims: [wsClaim('gone-repo::/work/x')],
          view: { activeWorkspace: null, activeRepoId: null }
        }
      }
    ]

    const result = pruneRestoredWindowClaims(records, {
      registeredProjects: new Set([projectIdentityOf(HOST, REPO_A)]),
      existingFolderWorkspaces: new Set([workspaceIdentityOf(HOST, BOT_2_HOME)]),
      archivedWorkspaces: new Set([workspaceIdentityOf(HOST, WS_1)]),
      existingBotIdsByHome: new Map([[workspaceIdentityOf(HOST, BOT_2_HOME), 'bot-2']])
    })

    expect(result.prunedWindowKeys).toEqual(['win-dead'])
    expect(result.restorable.map((r) => r.windowKey)).toEqual(['win-bot', 'win-ws'])

    const wsRestored = result.restorable.find((r) => r.windowKey === 'win-ws')
    expect(wsRestored?.payload.claims).toEqual([wsClaim(WS_2)])
    expect(wsRestored?.payload.view.activeWorkspace).toEqual({
      hostId: HOST,
      workspaceKey: WS_2
    })

    const botRestored = result.restorable.find((r) => r.windowKey === 'win-bot')
    expect(botRestored?.payload.claims).toEqual([botClaim('bot-2', BOT_2_HOME)])
    expect(botRestored?.payload.view.activeWorkspace).toEqual({
      hostId: HOST,
      workspaceKey: BOT_2_HOME
    })
  })

  it('reopens a closed main window on toolbar Move back when a non-first claim returns to main', async () => {
    const { service, liveWindows, readyWindows, getMainReopenCount } = makeHarness()
    const proj = await service.claim(
      { kind: 'project', hostId: HOST, repoId: REPO_A },
      'new-window',
      { cause: 'user' }
    )
    expect(proj.ok).toBe(true)
    if (!proj.ok) {
      return
    }

    // claims[0] (WS_1) belongs to REPO_A's project window; claims[1] (WS_3) belongs to main.
    const multi = await service.claimBatch([wsClaim(WS_1), wsClaim(WS_3)], 'new-window', {
      cause: 'user'
    })
    expect(multi.ok).toBe(true)
    if (!multi.ok) {
      return
    }

    liveWindows.delete(MAIN_WINDOW_KEY)
    readyWindows.delete(MAIN_WINDOW_KEY)

    await service.release(multi.windowKey)

    expect(getMainReopenCount()).toBe(1)
    expect(liveWindows.has(MAIN_WINDOW_KEY)).toBe(true)
    expect(service.ownerOf(workspaceIdentityOf(HOST, WS_1))).toBe(proj.windowKey)
    expect(service.ownerOf(workspaceIdentityOf(HOST, WS_3))).toBe(MAIN_WINDOW_KEY)
  })

  it('reopens a closed main window on per-item and batch Move back even when the source window stays open', async () => {
    const { service, liveWindows, readyWindows, getMainReopenCount, closedWindows } = makeHarness()
    const proj = await service.claim(
      { kind: 'project', hostId: HOST, repoId: REPO_A },
      'new-window',
      { cause: 'user' }
    )
    expect(proj.ok).toBe(true)
    if (!proj.ok) {
      return
    }

    const multi = await service.claimBatch([wsClaim(WS_1), wsClaim(WS_3)], 'new-window', {
      cause: 'user'
    })
    expect(multi.ok).toBe(true)
    if (!multi.ok) {
      return
    }

    // Per-item release of WS_3 (non-first claim) while main is closed and multi stays open.
    liveWindows.delete(MAIN_WINDOW_KEY)
    readyWindows.delete(MAIN_WINDOW_KEY)

    await service.release(multi.windowKey, wsClaim(WS_3))

    expect(getMainReopenCount()).toBe(1)
    expect(closedWindows).toEqual([])
    expect(service.ownerOf(workspaceIdentityOf(HOST, WS_3))).toBe(MAIN_WINDOW_KEY)
    expect(service.ownerOf(workspaceIdentityOf(HOST, WS_1))).toBe(multi.windowKey)

    // Batch releaseItems of a single item from a multi-claim window while main is closed.
    const multi2 = await service.claimBatch([wsClaim(WS_1), wsClaim(WS_3)], 'new-window', {
      cause: 'user'
    })
    expect(multi2.ok).toBe(true)
    if (!multi2.ok) {
      return
    }

    liveWindows.delete(MAIN_WINDOW_KEY)
    readyWindows.delete(MAIN_WINDOW_KEY)

    await service.releaseItems([wsClaim(WS_3)])

    expect(getMainReopenCount()).toBe(2)
    expect(service.ownerOf(workspaceIdentityOf(HOST, WS_3))).toBe(MAIN_WINDOW_KEY)
    expect(service.ownerOf(workspaceIdentityOf(HOST, WS_1))).toBe(multi2.windowKey)
  })

  it('does not reopen a closed main window when every released claim returns to a live project window', async () => {
    const { service, liveWindows, readyWindows, getMainReopenCount } = makeHarness()
    const proj = await service.claim(
      { kind: 'project', hostId: HOST, repoId: REPO_A },
      'new-window',
      { cause: 'user' }
    )
    expect(proj.ok).toBe(true)
    if (!proj.ok) {
      return
    }

    const multi = await service.claimBatch([wsClaim(WS_1), wsClaim(WS_2)], 'new-window', {
      cause: 'user'
    })
    expect(multi.ok).toBe(true)
    if (!multi.ok) {
      return
    }

    liveWindows.delete(MAIN_WINDOW_KEY)
    readyWindows.delete(MAIN_WINDOW_KEY)

    await service.release(multi.windowKey)

    expect(getMainReopenCount()).toBe(0)
    expect(liveWindows.has(MAIN_WINDOW_KEY)).toBe(false)
    expect(service.ownerOf(workspaceIdentityOf(HOST, WS_1))).toBe(proj.windowKey)
    expect(service.ownerOf(workspaceIdentityOf(HOST, WS_2))).toBe(proj.windowKey)
  })

  it('adds a newly created workspace to an existing workspace window and a newly created bot to an existing bot window', async () => {
    const bot1Row = makeRow(BOT_1_HOME, 'folder-group:bots')
    const bot2Row = makeRow(BOT_2_HOME, 'folder-group:bots')
    const groupHome = folderWorkspaceKey('fw-group-1')
    const groupRow = makeRow(groupHome, 'folder-group:bots')
    const { service, openedWindows } = makeHarness({
      rows: [makeRow(WS_1, REPO_A), makeRow(WS_3, REPO_B), bot1Row, bot2Row, groupRow],
      bots: [
        { botId: 'bot-1', homeKey: BOT_1_HOME },
        { botId: 'bot-2', homeKey: BOT_2_HOME },
        { botId: 'group-1', homeKey: groupHome }
      ]
    })

    // 1-workspace window -> claiming a newly created workspace into it turns it into a 2-workspace group.
    const wsWin = await service.claim(wsClaim(WS_1), 'new-window', { cause: 'user' })
    expect(wsWin.ok).toBe(true)
    if (!wsWin.ok) {
      return
    }
    const joinedWs = await service.claim(
      wsClaim(WS_3),
      { windowKey: wsWin.windowKey },
      { cause: 'user' }
    )
    expect(joinedWs).toEqual({ ok: true, windowKey: wsWin.windowKey })
    expect(service.ownerOf(workspaceIdentityOf(HOST, WS_1))).toBe(wsWin.windowKey)
    expect(service.ownerOf(workspaceIdentityOf(HOST, WS_3))).toBe(wsWin.windowKey)

    // 1-bot window -> claiming a newly created bot and then a newly created group adds both to that bot window.
    const botWin = await service.claim(
      { kind: 'bot', hostId: HOST, homeWorkspaceKey: BOT_1_HOME, botId: 'bot-1' },
      'new-window',
      { cause: 'user' }
    )
    expect(botWin.ok).toBe(true)
    if (!botWin.ok) {
      return
    }
    const joinedBot = await service.claim(
      { kind: 'bot', hostId: HOST, homeWorkspaceKey: BOT_2_HOME, botId: 'bot-2' },
      { windowKey: botWin.windowKey },
      { cause: 'user' }
    )
    expect(joinedBot).toEqual({ ok: true, windowKey: botWin.windowKey })
    const joinedGroup = await service.claim(
      { kind: 'bot', hostId: HOST, homeWorkspaceKey: groupHome, botId: 'group-1' },
      { windowKey: botWin.windowKey },
      { cause: 'user' }
    )
    expect(joinedGroup).toEqual({ ok: true, windowKey: botWin.windowKey })
    expect(service.ownerOf(workspaceIdentityOf(HOST, BOT_1_HOME))).toBe(botWin.windowKey)
    expect(service.ownerOf(workspaceIdentityOf(HOST, BOT_2_HOME))).toBe(botWin.windowKey)
    expect(service.ownerOf(workspaceIdentityOf(HOST, groupHome))).toBe(botWin.windowKey)

    // Mismatched kinds are still refused.
    expect(
      await service.claim(wsClaim(WS_1), { windowKey: botWin.windowKey }, { cause: 'user' })
    ).toEqual({ ok: false, code: 'invalid_target' })
    expect(
      await service.claim(
        { kind: 'bot', hostId: HOST, homeWorkspaceKey: BOT_1_HOME, botId: 'bot-1' },
        { windowKey: wsWin.windowKey },
        { cause: 'user' }
      )
    ).toEqual({ ok: false, code: 'invalid_target' })

    // Only the two initial windows were opened; joining reused them.
    expect(openedWindows.map((entry) => entry.windowKey)).toEqual([
      wsWin.windowKey,
      botWin.windowKey
    ])
  })

  it('restores a bot group in a bot window without opening the group DB, and skips group reads when Bots is off or a bot matches', () => {
    const botsRoot = botsRootFolder()
    const groupHomeId = 'fw-group-relaunch'
    const groupHomeKey = folderWorkspaceKey(groupHomeId)
    const botHomeId = 'fw-bot-relaunch'
    const botHomeKey = folderWorkspaceKey(botHomeId)
    let groupFolderPresent = true
    let botsEnabled = true
    const getLocalBotGroups = vi.fn(() => [])

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double exposes only the store reads used by createRuntimeWindowOwnershipCatalog
    const fakeStore = {
      getRepos: () => [{ id: REPO_A, path: '/work/repo-a', displayName: 'Repo A' }],
      getAllWorktreeMeta: () => ({}),
      getProjectGroups: () => [{ id: 'pg-bots', name: 'Bots', parentPath: botsRoot }],
      getBots: () => [{ id: 'bot-1', name: 'Triage', folderWorkspaceId: botHomeId }],
      getFolderWorkspaces: () => [
        {
          id: botHomeId,
          name: 'Triage',
          folderPath: `${botsRoot}/triage`,
          projectGroupId: 'pg-bots',
          executionHostId: HOST
        },
        ...(groupFolderPresent
          ? [
              {
                id: groupHomeId,
                name: 'Design Squad',
                folderPath: `${botsRoot}/group-design-squad`,
                projectGroupId: 'pg-bots',
                executionHostId: HOST
              }
            ]
          : [])
      ],
      getFolderWorkspace: (id: string) =>
        id === groupHomeId && groupFolderPresent
          ? { id: groupHomeId, name: 'Design Squad', folderPath: `${botsRoot}/group-design-squad` }
          : undefined
    } as unknown as RuntimeStore

    const catalog = createRuntimeWindowOwnershipCatalog({
      getStore: () => fakeStore,
      getWorkspaceRows: () => null,
      getPairedServerRows: () => null,
      getCachedResolvedWorktrees: () => [],
      getOwnInstallationId: () => undefined,
      areBotsEnabled: () => botsEnabled,
      getLocalBotGroups
    })

    const groupRecord: PersistedOwnershipWindowRecord = {
      windowKey: 'win-bot-group',
      kind: 'bot',
      payload: {
        v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
        claims: [botClaim('group-1', groupHomeKey)],
        view: {
          activeWorkspace: { hostId: HOST, workspaceKey: groupHomeKey },
          activeRepoId: null
        }
      }
    }

    // Relaunch before orchestration DB opens: group claim survives via its Bots home folder and title falls back to folder name.
    const restored = pruneRestoredWindowClaims([groupRecord], catalog.getRestoreCatalogSnapshot())
    expect(restored.prunedWindowKeys).toEqual([])
    expect(restored.restorable.map((r) => r.windowKey)).toEqual(['win-bot-group'])
    expect(restored.restorable[0].payload.claims).toEqual([botClaim('group-1', groupHomeKey)])

    // Regular bot and non-bot claim lookups never touch getLocalBotGroups.
    getLocalBotGroups.mockClear()
    expect(catalog.hasBot?.(HOST, botHomeKey, 'bot-1')).toBe(true)
    expect(catalog.isBotHome?.(HOST, botHomeKey)).toBe(true)
    expect(
      catalog.describeClaimTitles?.([
        { kind: 'project', hostId: HOST, repoId: REPO_A },
        botClaim('bot-1', botHomeKey)
      ])
    ).toEqual(['Repo A', 'Triage'])
    expect(getLocalBotGroups).not.toHaveBeenCalled()

    // Deleting the group's home folder prunes the window on relaunch.
    groupFolderPresent = false
    expect(
      pruneRestoredWindowClaims([groupRecord], catalog.getRestoreCatalogSnapshot()).prunedWindowKeys
    ).toEqual(['win-bot-group'])

    // When Bots is turned off, getLocalBotGroups is skipped on every path and bot-group claims are pruned.
    groupFolderPresent = true
    botsEnabled = false
    getLocalBotGroups.mockClear()
    expect(
      pruneRestoredWindowClaims([groupRecord], catalog.getRestoreCatalogSnapshot()).prunedWindowKeys
    ).toEqual(['win-bot-group'])
    expect(catalog.hasBot?.(HOST, groupHomeKey, 'group-1')).toBe(false)
    expect(catalog.isBotHome?.(HOST, groupHomeKey)).toBe(false)
    expect(catalog.describeClaimTitles?.([botClaim('group-1', groupHomeKey)])).toEqual([
      'Design Squad'
    ])
    expect(getLocalBotGroups).not.toHaveBeenCalled()
  })
})
