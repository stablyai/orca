import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  projectIdentityOf,
  workspaceIdentityOf,
  type BotWindowClaim,
  type WindowOwnershipPayload,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type { FolderLineageRecordOf } from '../../../shared/worktree/lineage/folder-lineage-parents'
import type { Worktree } from '../../../shared/worktree/types'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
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

describe('WindowOwnershipService bot window invariants', () => {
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
})
