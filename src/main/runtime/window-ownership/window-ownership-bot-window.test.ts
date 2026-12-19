import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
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
import {
  folderWorkspaceKey,
  type WorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { hasCatalogBot, isCatalogBotHome } from './runtime-window-ownership-bot-catalog'
import { WindowOwnershipService } from './window-ownership'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import { workspacesInDiff } from './window-ownership-validation'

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
  initialRowsWaitTimeoutMs?: number
  isBotHome?: (hostId: ExecutionHostId, workspaceKey: string) => boolean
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
  const focusedWindows: string[] = []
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
      focusWindow: (key) => {
        focusedWindows.push(key)
        return true
      },
      requestRelease: async (_windowKey, request) => ({
        transferId: request.transferId,
        heldInput: Object.fromEntries(
          Object.entries(options.heldInput ?? {}).map(([ptyId, data]) => [
            ptyId,
            [{ data, inputKind: 'driving' as const }]
          ])
        )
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
        heldInputsWritten.push({
          ptyId,
          toWindowKey: targetWindowKey,
          heldInput: heldInput?.map((segment) => segment.data).join('')
        })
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
      ...(options.isBotHome ? { isBotHome: options.isBotHome } : {}),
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
    service: new WindowOwnershipService(
      ports,
      options.initialRowsWaitTimeoutMs !== undefined
        ? { initialRowsWaitTimeoutMs: options.initialRowsWaitTimeoutMs }
        : undefined
    ),
    holders,
    heldInputsWritten,
    publishedOwnerChanges,
    persistedPayloads,
    closedWindows,
    destroyedWindows,
    focusedWindows,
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
    // Bot home folder is present synchronously from store before git worktree rows finish scanning.
    const rows: Worktree[] = [makeRow(BOT_HOME, { repoId: 'folder-group:bots' })]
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

    rows.push(makeRow(WORKER_1), makeRow(WORKER_2))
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

  it('6. a new worker created or re-parented under a popped-out bot joins the bot window and focusSecondaryTabOwner skips main', async () => {
    const BOT_HOME = folderWorkspaceKey('bot-home-join')
    const BOT_HOME_ID = workspaceIdentityOf(HOST, BOT_HOME)
    const NEW_WORKER = `${REPO_A}::/work/bot-new-w1`
    const NEW_WORKER_ID = workspaceIdentityOf(HOST, NEW_WORKER)
    const REPARENTED = `${REPO_A}::/work/reparented-w2`
    const REPARENTED_ID = workspaceIdentityOf(HOST, REPARENTED)
    const parentByRow = new Map<string, WorkspaceKey>()
    const rows = [
      makeRow(BOT_HOME, { repoId: 'folder-group:bots' }),
      makeRow(REPARENTED),
      makeRow(WS_MAIN)
    ]

    const h = createBotHarness({
      rows,
      folderRecordOf: (row) => {
        const parent = parentByRow.get(row.id)
        return parent ? { parentWorkspaceKey: parent } : null
      },
      bots: [{ botId: 'bot-join', homeWorkspaceKey: BOT_HOME, name: 'Join Bot' }]
    })

    // Before pop-out, main owns the home: focusSecondaryTabOwner must NOT focus main.
    h.focusedWindows.length = 0
    expect(h.service.focusSecondaryTabOwner(BOT_HOME_ID, 'chat-tab-1')).toBe(false)
    expect(h.focusedWindows).toEqual([])

    const opened = await h.service.claim(
      { kind: 'bot', hostId: HOST, homeWorkspaceKey: BOT_HOME, botId: 'bot-join' },
      'new-window',
      { cause: 'user' }
    )
    expect(opened.ok).toBe(true)
    if (!opened.ok) {
      return
    }
    const botWin = opened.windowKey
    h.focusedWindows.length = 0

    expect(h.service.focusSecondaryTabOwner(BOT_HOME_ID, 'chat-tab-1')).toBe(true)
    expect(h.focusedWindows).toEqual([botWin])

    // Brand-new worker created under the bot home commits synchronously via reconcileCreatedWorktree.
    rows.push(makeRow(NEW_WORKER))
    parentByRow.set(NEW_WORKER, BOT_HOME)
    await h.service.reconcileCreatedWorktree(HOST, NEW_WORKER)
    expect(h.service.ownerOf(NEW_WORKER_ID)).toBe(botWin)

    // Re-parenting an existing workspace under the bot home moves it on scheduleMembershipReconcile.
    parentByRow.set(REPARENTED, BOT_HOME)
    h.service.scheduleMembershipReconcile()
    await Promise.resolve()
    await h.service.waitForOwnershipSettled()
    expect(h.service.ownerOf(REPARENTED_ID)).toBe(botWin)
    expect(h.service.ownerOf(WS_MAIN_ID)).toBe(MAIN_WINDOW_KEY)
  })

  it('7. claim validation, catalog checks, and workspacesInDiff enforce bot refusals and home/workspace conflicts', async () => {
    const BOT_HOME = folderWorkspaceKey('bot-home-val')
    const ARCHIVED_HOME = folderWorkspaceKey('bot-home-archived')
    const MISSING_HOME = folderWorkspaceKey('bot-home-missing')
    const BOT_CLAIM: BotWindowClaim = {
      kind: 'bot',
      hostId: HOST,
      homeWorkspaceKey: BOT_HOME,
      botId: 'bot-val'
    }
    expect(workspacesInDiff({ changes: [], batches: [] }, BOT_CLAIM)).toEqual([
      workspaceIdentityOf(HOST, BOT_HOME)
    ])

    const h = createBotHarness({
      rows: [
        makeRow(BOT_HOME, { repoId: 'folder-group:bots' }),
        makeRow(ARCHIVED_HOME, { repoId: 'folder-group:bots', isArchived: true }),
        makeRow(WS_MAIN)
      ],
      bots: [
        { botId: 'bot-val', homeWorkspaceKey: BOT_HOME, name: 'Val Bot' },
        { botId: 'bot-arch', homeWorkspaceKey: ARCHIVED_HOME, name: 'Archived Bot' },
        { botId: 'bot-miss', homeWorkspaceKey: MISSING_HOME, name: 'Missing Home Bot' }
      ],
      isBotHome: (hostId, wsKey) => hostId === HOST && wsKey === BOT_HOME
    })

    expect(
      await h.service.claim(
        { kind: 'bot', hostId: HOST, homeWorkspaceKey: BOT_HOME, botId: 'unknown-bot' },
        'new-window',
        { cause: 'user' }
      )
    ).toEqual({ ok: false, code: 'item_not_found' })
    expect(
      await h.service.claim(
        { kind: 'bot', hostId: HOST, homeWorkspaceKey: ARCHIVED_HOME, botId: 'bot-arch' },
        'new-window',
        { cause: 'user' }
      )
    ).toEqual({ ok: false, code: 'workspace_archived' })
    expect(
      await h.service.claim(
        { kind: 'bot', hostId: HOST, homeWorkspaceKey: MISSING_HOME, botId: 'bot-miss' },
        'new-window',
        { cause: 'user' }
      )
    ).toEqual({ ok: false, code: 'item_not_found' })

    // Bot home cannot be popped out as a plain workspace window before or after bot pop-out.
    expect(
      await h.service.claim(
        { kind: 'workspace', hostId: HOST, workspaceKey: BOT_HOME },
        'new-window',
        { cause: 'user' }
      )
    ).toEqual({ ok: false, code: 'invalid_target' })
    expect(await h.service.claim(BOT_CLAIM, 'new-window', { cause: 'user' })).toMatchObject({
      ok: true
    })
    expect(
      await h.service.claim(
        { kind: 'workspace', hostId: HOST, workspaceKey: BOT_HOME },
        'new-window',
        { cause: 'user' }
      )
    ).toEqual({ ok: false, code: 'invalid_target' })

    // Reverse: a bot claim whose home already has a workspace claim is refused.
    const h2 = createBotHarness({
      rows: [makeRow(BOT_HOME, { repoId: 'folder-group:bots' })],
      bots: [{ botId: 'bot-val', homeWorkspaceKey: BOT_HOME, name: 'Val Bot' }]
    })
    expect(
      await h2.service.claim(
        { kind: 'workspace', hostId: HOST, workspaceKey: BOT_HOME },
        'new-window',
        { cause: 'user' }
      )
    ).toMatchObject({ ok: true })
    expect(await h2.service.claim(BOT_CLAIM, 'new-window', { cause: 'user' })).toEqual({
      ok: false,
      code: 'invalid_target'
    })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double exposes only getBots read by hasCatalogBot/isCatalogBotHome
    const fakeStore = {
      getBots: () => [{ id: 'bot-1', folderWorkspaceId: 'home-1' }]
    } as unknown as RuntimeStore
    const homeKey = folderWorkspaceKey('home-1')
    expect(hasCatalogBot(fakeStore, true, HOST, homeKey, 'bot-1')).toBe(true)
    expect(hasCatalogBot(fakeStore, true, HOST, homeKey, 'wrong')).toBe(false)
    expect(hasCatalogBot(fakeStore, false, HOST, homeKey, 'bot-1')).toBe(false)
    expect(
      hasCatalogBot(fakeStore, true, toRuntimeExecutionHostId('env-1'), homeKey, 'remote')
    ).toBe(true)
    expect(hasCatalogBot(fakeStore, true, toSshExecutionHostId('box-1'), homeKey, 'ssh')).toBe(
      false
    )
    expect(isCatalogBotHome(fakeStore, true, HOST, homeKey)).toBe(true)
    expect(isCatalogBotHome(fakeStore, false, HOST, homeKey)).toBe(false)
  })

  it('8. bot pop-out awaits initial rows before planning so workers move in the initial commit', async () => {
    const BOT_HOME = folderWorkspaceKey('bot-home-wait')
    const BOT_HOME_ID = workspaceIdentityOf(HOST, BOT_HOME)
    const WORKER_1 = `${REPO_A}::/work/bot-wait-w1`
    const WORKER_1_ID = workspaceIdentityOf(HOST, WORKER_1)
    const rows = [makeRow(BOT_HOME, { repoId: 'folder-group:bots' })]
    let resolveRows!: () => void
    const rowsLoaded = new Promise<void>((resolve) => {
      resolveRows = resolve
    })

    const h = createBotHarness({
      rows,
      folderRecordOf: (row) => (row.id === WORKER_1 ? { parentWorkspaceKey: BOT_HOME } : null),
      bots: [{ botId: 'bot-wait', homeWorkspaceKey: BOT_HOME, name: 'Wait Bot' }],
      waitForInitialRows: () => rowsLoaded,
      initialRowsWaitTimeoutMs: 500
    })

    const claimPromise = h.service.claim(
      { kind: 'bot', hostId: HOST, homeWorkspaceKey: BOT_HOME, botId: 'bot-wait' },
      'new-window',
      { cause: 'user' }
    )
    await Promise.resolve()
    rows.push(makeRow(WORKER_1))
    resolveRows()

    const result = await claimPromise
    expect(result.ok).toBe(true)
    if (!result.ok) {
      return
    }
    expect(h.service.ownerOf(BOT_HOME_ID)).toBe(result.windowKey)
    expect(h.service.ownerOf(WORKER_1_ID)).toBe(result.windowKey)
  })
  it('publishes a nested bot release owner even when the reconcile that nested it fails', async () => {
    const HOME_1 = folderWorkspaceKey('bot-home-1')
    const HOME_2 = folderWorkspaceKey('bot-home-2')
    const HOME_2_ID = workspaceIdentityOf(HOST, HOME_2)
    const WORKER = `${REPO_A}::/work/bot-1-worker`
    const claimOf = (homeWorkspaceKey: string, botId: string): BotWindowClaim => ({
      kind: 'bot',
      hostId: HOST,
      homeWorkspaceKey,
      botId
    })
    let nested = false
    const h = createBotHarness({
      rows: [
        makeRow(HOME_1, { repoId: 'folder-group:bots' }),
        makeRow(HOME_2, { repoId: 'folder-group:bots' }),
        makeRow(WORKER)
      ],
      // One reparent nests bot 2 under bot 1 and moves a worker with a live PTY into bot 1's window.
      folderRecordOf: (row) =>
        nested && (row.id === HOME_2 || row.id === WORKER) ? { parentWorkspaceKey: HOME_1 } : null,
      bots: [
        { botId: 'bot-1', homeWorkspaceKey: HOME_1, name: 'Outer' },
        { botId: 'bot-2', homeWorkspaceKey: HOME_2, name: 'Inner' }
      ]
    })
    const outer = await h.service.claim(claimOf(HOME_1, 'bot-1'), 'new-window', { cause: 'user' })
    const inner = await h.service.claim(claimOf(HOME_2, 'bot-2'), 'new-window', { cause: 'user' })
    expect(outer.ok && inner.ok).toBe(true)
    if (!outer.ok) {
      return
    }
    h.service.bindPty('pty-worker', workspaceIdentityOf(HOST, WORKER))
    const failingPorts = h.service['ports'].ptys
    h.service.setPorts({ ptys: { ...failingPorts, movePtyToWindow: () => false } })
    const broadcast: (Readonly<Record<string, string>> | undefined)[] = []
    h.portCallbacks.onBroadcastChanged = () =>
      broadcast.push(h.service.claimsSnapshot().botReleaseOwnerByHome)

    nested = true
    await h.service.reconcileMembershipNow()

    expect(h.service.claimsSnapshot().botReleaseOwnerByHome).toEqual({
      [HOME_2_ID]: outer.windowKey
    })
    expect(broadcast.at(-1)).toEqual({ [HOME_2_ID]: outer.windowKey })
  })
  it('refuses a Move to Main that would land in an enclosing bot window nested after the snapshot', async () => {
    const HOME_1 = folderWorkspaceKey('bot-home-1')
    const HOME_2 = folderWorkspaceKey('bot-home-2')
    const HOME_2_ID = workspaceIdentityOf(HOST, HOME_2)
    const innerClaim: BotWindowClaim = {
      kind: 'bot',
      hostId: HOST,
      homeWorkspaceKey: HOME_2,
      botId: 'bot-2'
    }
    let nested = false
    const h = createBotHarness({
      rows: [
        makeRow(HOME_1, { repoId: 'folder-group:bots' }),
        makeRow(HOME_2, { repoId: 'folder-group:bots' })
      ],
      folderRecordOf: (row) =>
        nested && row.id === HOME_2 ? { parentWorkspaceKey: HOME_1 } : null,
      bots: [
        { botId: 'bot-1', homeWorkspaceKey: HOME_1, name: 'Outer' },
        { botId: 'bot-2', homeWorkspaceKey: HOME_2, name: 'Inner' }
      ]
    })
    const outerClaim = { ...innerClaim, homeWorkspaceKey: HOME_1, botId: 'bot-1' }
    const outer = await h.service.claim(outerClaim, 'new-window', { cause: 'user' })
    const inner = await h.service.claim(innerClaim, 'new-window', { cause: 'user' })
    if (!outer.ok || !inner.ok) {
      throw new Error('setup claims failed')
    }
    // The renderer offered Main from this snapshot; bot 2 is nested under bot 1 before the RPC lands.
    expect(h.service.claimsSnapshot().botReleaseOwnerByHome ?? {}).toEqual({})
    nested = true

    await expect(h.service.release(inner.windowKey, innerClaim, true)).resolves.toEqual({
      ok: false,
      code: 'target_failed'
    })
    expect(h.service.ownerOf(HOME_2_ID)).toBe(inner.windowKey)
    expect(h.service.claimsSnapshot().claims).toContainEqual(
      expect.objectContaining({ windowKey: inner.windowKey, claims: [innerClaim] })
    )

    nested = false
    await expect(h.service.release(inner.windowKey, innerClaim, true)).resolves.toEqual({
      ok: true,
      windowKey: MAIN_WINDOW_KEY
    })
    expect(h.service.ownerOf(HOME_2_ID)).toBe(MAIN_WINDOW_KEY)
  })
})
