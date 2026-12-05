import { describe, expect, it } from 'vitest'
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
  type WindowOwnershipPayload,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type { FolderLineageRecordOf } from '../../../shared/worktree/lineage/folder-lineage-parents'
import type { Worktree } from '../../../shared/worktree/types'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../shared/workspace/identity/floating-workspace-id'
import { closedWindowRecordOf } from './window-group-ownership'
import { WindowOwnershipService } from './window-ownership'
import type { WindowOwnershipPorts } from './window-ownership-ports'

const HOST: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
const REPO_A = 'repo-a'
const WS_MAIN = `${REPO_A}::/work/main-ws`
const WS_MAIN_ID = workspaceIdentityOf(HOST, WS_MAIN)

function makeRow(id: string, overrides: Partial<Worktree> = {}): Worktree {
  return {
    id,
    repoId: REPO_A,
    hostId: HOST,
    path: id.split('::')[1] ?? '/work/a',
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

function createBotHarness(options: {
  rows: Worktree[]
  folderRecordOf?: FolderLineageRecordOf<Worktree>
  bots: readonly {
    readonly botId: string
    readonly homeWorkspaceKey: string
    readonly name: string
  }[]
  botsDisabled?: boolean
  openSucceeds?: boolean
  readySucceeds?: boolean
  heldInput?: Record<string, string>
  waitForInitialRows?: () => Promise<void>
}) {
  const { rows } = options
  const liveWindows = new Set<string>([MAIN_WINDOW_KEY])
  const readyWindows = new Set<string>([MAIN_WINDOW_KEY])
  const holders = new Map<string, string>()
  const heldInputsWritten: { ptyId: string; toWindowKey: string; heldInput?: string }[] = []
  const publishedOwnerChanges: WorkspaceIdentity[][] = []
  const persistedPayloads = new Map<
    string,
    { payload: WindowOwnershipPayload; parentWindowKey?: string }
  >()
  const closedWindows: string[] = []
  const destroyedWindows: string[] = []
  const openRequests: { kind: string; windowKey: string; bounds?: unknown }[] = []
  const portCallbacks: {
    onMovePty?: (ptyId: string, toWindowKey: string) => void
    onPublishLayout?: (workspaces: readonly WorkspaceIdentity[]) => void
    onBroadcastChanged?: () => void
  } = {}

  const ports: WindowOwnershipPorts = {
    windows: {
      isLive: (key) => liveWindows.has(key),
      isReady: (key) => readyWindows.has(key),
      openWindow: (req) => {
        if (options.openSucceeds === false) {
          return false
        }
        openRequests.push({ kind: req.kind, windowKey: req.windowKey, bounds: req.bounds })
        liveWindows.add(req.windowKey)
        if (options.readySucceeds !== false) {
          readyWindows.add(req.windowKey)
        }
        return true
      },
      waitUntilReady: async (key) => readyWindows.has(key),
      destroyWindow: (key) => {
        destroyedWindows.push(key)
        liveWindows.delete(key)
        readyWindows.delete(key)
      },
      closeWindow: (key) => {
        closedWindows.push(key)
        liveWindows.delete(key)
        readyWindows.delete(key)
      },
      focusWindow: () => true,
      requestRelease: async (_windowKey, request) => ({
        transferId: request.transferId,
        heldInput: options.heldInput ?? {}
      }),
      notifyReleaseAborted: () => {},
      broadcastChanged: () => {
        portCallbacks.onBroadcastChanged?.()
      },
      sendMoved: () => {},
      sendMoveFailed: () => {},
      getBounds: () => ({ x: 100, y: 120, width: 1100, height: 760 }),
      listRegisteredWindowKeys: () => [...liveWindows]
    },
    ptys: {
      movePtyToWindow: (ptyId, targetWindowKey, heldInput) => {
        portCallbacks.onMovePty?.(ptyId, targetWindowKey)
        holders.set(ptyId, targetWindowKey)
        heldInputsWritten.push({ ptyId, toWindowKey: targetWindowKey, heldInput })
        return true
      },
      bindPtyToWindow: (ptyId, ownerWindowKey) => {
        holders.set(ptyId, ownerWindowKey)
      },
      clearPtyHolder: (ptyId) => {
        holders.delete(ptyId)
      }
    },
    layout: {
      publishOwnerChange: (workspaces) => {
        portCallbacks.onPublishLayout?.(workspaces)
        publishedOwnerChanges.push([...workspaces])
      }
    },
    persistence: {
      setWindowPayload: (windowKey, payload, opts) => {
        persistedPayloads.set(windowKey, { payload, parentWindowKey: opts?.parentWindowKey })
      },
      clearWindowPayload: (windowKey) => {
        persistedPayloads.delete(windowKey)
      }
    },
    catalog: {
      getMembershipInput: () => ({
        rows,
        ...(options.folderRecordOf ? { folderRecordOf: options.folderRecordOf } : {})
      }),
      getRestoreCatalogSnapshot: () => ({
        registeredProjects: new Set([projectIdentityOf(HOST, REPO_A)]),
        existingFolderWorkspaces: new Set(
          options.bots.map((bot) => workspaceIdentityOf(HOST, bot.homeWorkspaceKey))
        ),
        existingBotIdsByHome: new Map(
          options.bots.map((bot) => [workspaceIdentityOf(HOST, bot.homeWorkspaceKey), bot.botId])
        ),
        ...(options.botsDisabled ? { botsDisabled: true } : {})
      }),
      hasProject: (hostId, repoId) => hostId === HOST && repoId === REPO_A,
      hasBot: (hostId, homeWorkspaceKey, botId) =>
        !options.botsDisabled &&
        hostId === HOST &&
        options.bots.some(
          (bot) => bot.botId === botId && bot.homeWorkspaceKey === homeWorkspaceKey
        ),
      describeClaimTitle: (claim) =>
        claim.kind === 'bot'
          ? (options.bots.find((bot) => bot.botId === claim.botId)?.name ?? claim.botId)
          : null,
      findWorkspaceRow: (hostId, workspaceKey) => {
        const row = rows.find((r) => (r.hostId ?? HOST) === hostId && r.id === workspaceKey)
        return row
          ? { exists: true, isArchived: row.isArchived, instanceId: row.instanceId }
          : { exists: false, isArchived: false }
      },
      getMainActiveWorkspace: () => ({ hostId: HOST, workspaceKey: WS_MAIN }),
      getMainActiveRepoId: () => REPO_A,
      ...(options.waitForInitialRows ? { waitForInitialRows: options.waitForInitialRows } : {})
    }
  }

  return {
    service: new WindowOwnershipService(ports),
    holders,
    heldInputsWritten,
    publishedOwnerChanges,
    persistedPayloads,
    closedWindows,
    destroyedWindows,
    openRequests,
    portCallbacks
  }
}

describe('WindowOwnershipService bot window invariants (B2 File 2)', () => {
  it('1. bot pop-out commit is atomic for claim, owners, PTY holders and frames across 1 + N workspaces', async () => {
    const BOT_HOME = folderWorkspaceKey('bot-home-1')
    const BOT_HOME_ID = workspaceIdentityOf(HOST, BOT_HOME)
    const WORKER_1 = `${REPO_A}::/work/bot-w1`
    const WORKER_2 = `${REPO_A}::/work/bot-w2`
    const WORKER_1_ID = workspaceIdentityOf(HOST, WORKER_1)
    const WORKER_2_ID = workspaceIdentityOf(HOST, WORKER_2)
    const BOT_CLAIM: BotWindowClaim = {
      kind: 'bot',
      hostId: HOST,
      homeWorkspaceKey: BOT_HOME,
      botId: 'bot-1'
    }

    const h = createBotHarness({
      rows: [
        makeRow(BOT_HOME, { repoId: 'folder-group:bots' }),
        makeRow(WORKER_1),
        makeRow(WORKER_2),
        makeRow(WS_MAIN)
      ],
      folderRecordOf: (row) =>
        row.id === WORKER_1 || row.id === WORKER_2 ? { parentWorkspaceKey: BOT_HOME } : null,
      bots: [{ botId: 'bot-1', homeWorkspaceKey: BOT_HOME, name: 'Layout owner' }],
      heldInput: { 'pty-w1': 'status\r' }
    })

    h.service.bindPty('pty-home', BOT_HOME_ID)
    h.service.bindPty('pty-w1', WORKER_1_ID)
    h.service.bindPty('pty-w2', WORKER_2_ID)
    h.service.bindPty('pty-main', WS_MAIN_ID)

    const observations: {
      event: string
      owners: [string, string, string, string]
      claimsCount: number
    }[] = []
    const observe = (event: string) => {
      observations.push({
        event,
        owners: [
          h.service.ownerOf(BOT_HOME_ID),
          h.service.ownerOf(WORKER_1_ID),
          h.service.ownerOf(WORKER_2_ID),
          h.service.ownerOf(WS_MAIN_ID)
        ],
        claimsCount: h.service.claimsSnapshot().claims.length
      })
    }
    h.portCallbacks.onMovePty = (ptyId) => observe(`pty:${ptyId}`)
    h.portCallbacks.onPublishLayout = () => observe('layout')
    h.portCallbacks.onBroadcastChanged = () => observe('broadcast')

    const result = await h.service.claim(BOT_CLAIM, 'new-window', { cause: 'user', select: true })
    expect(result.ok).toBe(true)
    if (!result.ok) {
      return
    }
    const botWin = result.windowKey

    expect(h.openRequests).toEqual([{ kind: 'bot', windowKey: botWin, bounds: undefined }])
    expect(h.service.ownerOf(BOT_HOME_ID)).toBe(botWin)
    expect(h.service.ownerOf(WORKER_1_ID)).toBe(botWin)
    expect(h.service.ownerOf(WORKER_2_ID)).toBe(botWin)
    expect(h.service.ownerOf(WS_MAIN_ID)).toBe(MAIN_WINDOW_KEY)

    // Every commit observer sees all 1 + 2 workspaces owned by the bot window and the claim committed.
    expect(observations.length).toBeGreaterThanOrEqual(5)
    for (const obs of observations) {
      expect(obs.owners).toEqual([botWin, botWin, botWin, MAIN_WINDOW_KEY])
      expect(obs.claimsCount).toBe(1)
    }

    expect(h.holders.get('pty-home')).toBe(botWin)
    expect(h.holders.get('pty-w1')).toBe(botWin)
    expect(h.holders.get('pty-w2')).toBe(botWin)
    expect(h.holders.get('pty-main')).toBe(MAIN_WINDOW_KEY)
    expect(h.heldInputsWritten).toContainEqual({
      ptyId: 'pty-w1',
      toWindowKey: botWin,
      heldInput: 'status\r'
    })

    expect(h.publishedOwnerChanges).toHaveLength(1)
    expect(new Set(h.publishedOwnerChanges[0])).toEqual(
      new Set([BOT_HOME_ID, WORKER_1_ID, WORKER_2_ID])
    )

    const listed = h.service.listWindows().windows.find((w) => w.windowKey === botWin)
    expect(listed).toMatchObject({
      windowKey: botWin,
      kind: 'bot',
      title: 'Layout owner',
      view: { activeWorkspace: { hostId: HOST, workspaceKey: BOT_HOME }, activeRepoId: null }
    })

    await h.service.release(botWin)
    expect(h.service.ownerOf(BOT_HOME_ID)).toBe(MAIN_WINDOW_KEY)
    expect(h.service.ownerOf(WORKER_1_ID)).toBe(MAIN_WINDOW_KEY)
    expect(h.service.ownerOf(WORKER_2_ID)).toBe(MAIN_WINDOW_KEY)
    expect(h.holders.get('pty-home')).toBe(MAIN_WINDOW_KEY)
    expect(h.holders.get('pty-w1')).toBe(MAIN_WINDOW_KEY)
    expect(h.holders.get('pty-w2')).toBe(MAIN_WINDOW_KEY)
    expect(h.service.hasLastClosedWindow()).toBe(false)
  })

  it('2. a failed target window leaves claims, owners, PTY holders and frames unchanged', async () => {
    const BOT_HOME = folderWorkspaceKey('bot-home-fail')
    const BOT_HOME_ID = workspaceIdentityOf(HOST, BOT_HOME)
    const WORKER_1 = `${REPO_A}::/work/bot-fail-w1`
    const WORKER_1_ID = workspaceIdentityOf(HOST, WORKER_1)
    const BOT_CLAIM: BotWindowClaim = {
      kind: 'bot',
      hostId: HOST,
      homeWorkspaceKey: BOT_HOME,
      botId: 'bot-fail'
    }

    for (const failureMode of [
      { openSucceeds: false, readySucceeds: true },
      { openSucceeds: true, readySucceeds: false }
    ]) {
      const h = createBotHarness({
        rows: [makeRow(BOT_HOME, { repoId: 'folder-group:bots' }), makeRow(WORKER_1)],
        folderRecordOf: (row) => (row.id === WORKER_1 ? { parentWorkspaceKey: BOT_HOME } : null),
        bots: [{ botId: 'bot-fail', homeWorkspaceKey: BOT_HOME, name: 'Fail Bot' }],
        ...failureMode
      })
      h.service.bindPty('pty-w1', WORKER_1_ID)

      const res = await h.service.claim(BOT_CLAIM, 'new-window', { cause: 'user' })
      expect(res).toEqual({ ok: false, code: 'target_failed' })
      expect(h.service.claimsSnapshot().claims).toEqual([])
      expect(h.service.ownerOf(BOT_HOME_ID)).toBe(MAIN_WINDOW_KEY)
      expect(h.service.ownerOf(WORKER_1_ID)).toBe(MAIN_WINDOW_KEY)
      expect(h.holders.get('pty-w1')).toBe(MAIN_WINDOW_KEY)
      expect(h.publishedOwnerChanges).toEqual([])
      expect(h.persistedPayloads.size).toBe(0)
      if (failureMode.openSucceeds) {
        expect(h.destroyedWindows).toHaveLength(1)
      }
    }
  })

  it('3. bot restore reserves the bot home and workers before ready resolves (F2)', async () => {
    const BOT_HOME = folderWorkspaceKey('bot-home-restore')
    const BOT_HOME_ID = workspaceIdentityOf(HOST, BOT_HOME)
    const WORKER_1 = `${REPO_A}::/work/bot-restore-w1`
    const WORKER_2 = `${REPO_A}::/work/bot-restore-w2`
    const WORKER_1_ID = workspaceIdentityOf(HOST, WORKER_1)
    const WORKER_2_ID = workspaceIdentityOf(HOST, WORKER_2)
    const rows: Worktree[] = []
    let resolveRows!: () => void
    const rowsLoaded = new Promise<void>((resolve) => {
      resolveRows = resolve
    })

    const h = createBotHarness({
      rows,
      folderRecordOf: (row) =>
        row.id === WORKER_1 || row.id === WORKER_2 ? { parentWorkspaceKey: BOT_HOME } : null,
      bots: [{ botId: 'bot-restore', homeWorkspaceKey: BOT_HOME, name: 'Restored Bot' }],
      waitForInitialRows: () => rowsLoaded
    })

    const restoreRun = h.service.beginRestore(
      Promise.resolve([
        {
          windowKey: 'win-bot',
          kind: 'bot',
          payload: {
            v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
            claims: [
              {
                kind: 'bot',
                hostId: HOST,
                homeWorkspaceKey: BOT_HOME,
                botId: 'bot-restore'
              }
            ],
            view: {
              activeWorkspace: { hostId: HOST, workspaceKey: BOT_HOME },
              activeRepoId: null
            }
          }
        }
      ])
    )

    let readyResolved = false
    void h.service.ready.then(() => {
      readyResolved = true
    })

    await Promise.resolve()
    await Promise.resolve()
    expect(readyResolved).toBe(false)

    rows.push(
      makeRow(BOT_HOME, { repoId: 'folder-group:bots' }),
      makeRow(WORKER_1),
      makeRow(WORKER_2)
    )
    resolveRows()
    await h.service.ready
    await restoreRun

    expect(readyResolved).toBe(true)
    expect(h.service.ownerOf(BOT_HOME_ID)).toBe('win-bot')
    expect(h.service.ownerOf(WORKER_1_ID)).toBe('win-bot')
    expect(h.service.ownerOf(WORKER_2_ID)).toBe('win-bot')
  })

  it('4. "bots off" (dropAllBotClaims) drops every bot claim in one mutation while keeping non-bot windows', async () => {
    const HOME_1 = folderWorkspaceKey('bot-off-1')
    const HOME_2 = folderWorkspaceKey('bot-off-2')
    const HOME_1_WS = workspaceIdentityOf(HOST, HOME_1)
    const HOME_2_WS = workspaceIdentityOf(HOST, HOME_2)
    const W1 = `${REPO_A}::/work/bot1-w1`
    const W2 = `${REPO_A}::/work/bot2-w1`
    const W1_ID = workspaceIdentityOf(HOST, W1)
    const W2_ID = workspaceIdentityOf(HOST, W2)

    const h = createBotHarness({
      rows: [
        makeRow(HOME_1, { repoId: 'folder-group:bots' }),
        makeRow(HOME_2, { repoId: 'folder-group:bots' }),
        makeRow(W1),
        makeRow(W2),
        makeRow(WS_MAIN)
      ],
      folderRecordOf: (row) =>
        row.id === W1
          ? { parentWorkspaceKey: HOME_1 }
          : row.id === W2
            ? { parentWorkspaceKey: HOME_2 }
            : null,
      bots: [
        { botId: 'bot-1', homeWorkspaceKey: HOME_1, name: 'Bot One' },
        { botId: 'bot-2', homeWorkspaceKey: HOME_2, name: 'Bot Two' }
      ]
    })

    h.service.bindPty('pty-w1', W1_ID)
    h.service.bindPty('pty-w2', W2_ID)
    h.service.bindPty('pty-proj', WS_MAIN_ID)

    const projClaim = await h.service.claim(
      { kind: 'project', hostId: HOST, repoId: REPO_A },
      'new-window',
      { cause: 'user' }
    )
    const bot1Claim = await h.service.claim(
      { kind: 'bot', hostId: HOST, homeWorkspaceKey: HOME_1, botId: 'bot-1' },
      'new-window',
      { cause: 'user' }
    )
    const bot2Claim = await h.service.claim(
      { kind: 'bot', hostId: HOST, homeWorkspaceKey: HOME_2, botId: 'bot-2' },
      'new-window',
      { cause: 'user' }
    )
    expect(projClaim.ok && bot1Claim.ok && bot2Claim.ok).toBe(true)
    if (!projClaim.ok || !bot1Claim.ok || !bot2Claim.ok) {
      return
    }

    let broadcastsDuringBotsOff = 0
    h.portCallbacks.onBroadcastChanged = () => {
      broadcastsDuringBotsOff += 1
    }
    const publishesBefore = h.publishedOwnerChanges.length

    await h.service.dropAllBotClaims()

    expect(broadcastsDuringBotsOff).toBe(1)
    expect(h.publishedOwnerChanges.length - publishesBefore).toBe(1)
    expect(new Set(h.publishedOwnerChanges.at(-1))).toEqual(
      new Set([HOME_1_WS, HOME_2_WS, W1_ID, W2_ID])
    )
    expect(new Set(h.closedWindows)).toEqual(new Set([bot1Claim.windowKey, bot2Claim.windowKey]))

    expect(h.service.ownerOf(HOME_1_WS)).toBe(MAIN_WINDOW_KEY)
    expect(h.service.ownerOf(HOME_2_WS)).toBe(MAIN_WINDOW_KEY)
    expect(h.service.ownerOf(W1_ID)).toBe(MAIN_WINDOW_KEY)
    expect(h.service.ownerOf(W2_ID)).toBe(MAIN_WINDOW_KEY)
    expect(h.holders.get('pty-w1')).toBe(MAIN_WINDOW_KEY)
    expect(h.holders.get('pty-w2')).toBe(MAIN_WINDOW_KEY)

    expect(h.service.ownerOf(WS_MAIN_ID)).toBe(projClaim.windowKey)
    expect(h.holders.get('pty-proj')).toBe(projClaim.windowKey)
    expect(h.service.claimsSnapshot().claims.map((c) => c.windowKey)).toEqual([projClaim.windowKey])
  })

  it('5. bot windows are never recorded for Reopen Closed Window across release, close, and unregister', async () => {
    const BOT_HOME = folderWorkspaceKey('bot-home-no-reopen')
    const BOT_HOME_ID = workspaceIdentityOf(HOST, BOT_HOME)
    const BOT_CLAIM: BotWindowClaim = {
      kind: 'bot',
      hostId: HOST,
      homeWorkspaceKey: BOT_HOME,
      botId: 'bot-no-reopen'
    }
    const bounds = { x: 40, y: 50, width: 1100, height: 760 }

    expect(closedWindowRecordOf([BOT_CLAIM], bounds, 'win-bot')).toBeNull()
    expect(
      closedWindowRecordOf(
        [
          { kind: 'workspace', hostId: HOST, workspaceKey: FLOATING_TERMINAL_WORKTREE_ID },
          BOT_CLAIM
        ],
        bounds,
        'win-bot'
      )
    ).toBeNull()

    const h = createBotHarness({
      rows: [makeRow(BOT_HOME, { repoId: 'folder-group:bots' }), makeRow(WS_MAIN)],
      bots: [{ botId: 'bot-no-reopen', homeWorkspaceKey: BOT_HOME, name: 'No Reopen Bot' }]
    })

    // Close via handleWindowClosing
    const open1 = await h.service.claim(BOT_CLAIM, 'new-window', { cause: 'user' })
    expect(open1.ok).toBe(true)
    if (!open1.ok) {
      return
    }
    await h.service.handleWindowClosing(open1.windowKey, bounds)
    expect(h.service.ownerOf(BOT_HOME_ID)).toBe(MAIN_WINDOW_KEY)
    expect(h.service.hasLastClosedWindow()).toBe(false)
    expect(await h.service.reopenLastClosedWindow()).toBeNull()

    // Close via handleWindowUnregistered
    const open2 = await h.service.claim(BOT_CLAIM, 'new-window', { cause: 'user' })
    expect(open2.ok).toBe(true)
    if (!open2.ok) {
      return
    }
    await h.service.handleWindowUnregistered(open2.windowKey, bounds)
    expect(h.service.ownerOf(BOT_HOME_ID)).toBe(MAIN_WINDOW_KEY)
    expect(h.service.hasLastClosedWindow()).toBe(false)
    expect(await h.service.reopenLastClosedWindow()).toBeNull()

    // Close via release
    const open3 = await h.service.claim(BOT_CLAIM, 'new-window', { cause: 'user' })
    expect(open3.ok).toBe(true)
    if (!open3.ok) {
      return
    }
    await h.service.release(open3.windowKey)
    expect(h.service.ownerOf(BOT_HOME_ID)).toBe(MAIN_WINDOW_KEY)
    expect(h.service.hasLastClosedWindow()).toBe(false)
    expect(
      await h.service.reopenLastClosedWindow({ expectedWindowKey: open3.windowKey })
    ).toBeNull()
  })
})
