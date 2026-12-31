import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  projectIdentityOf,
  workspaceIdentityOf,
  type Stage1WindowClaim,
  type WorkspaceIdentity,
  WINDOW_OWNERSHIP_PAYLOAD_VERSION as v,
  type BotWindowClaim,
  type WindowClaim,
  type WindowOwnershipPayload,
  type WindowWorkspaceRef,
  type WorkspaceWindowClaim
} from '#shared/window-ownership/window-claims'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { FolderLineageRecordOf } from '#shared/worktree/lineage/folder-lineage-parents'
import type { WorktreeLineage } from '#shared/worktree/lineage-types'
import type { Worktree } from '#shared/worktree/types'
import { WindowOwnershipService } from './window-ownership'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import { createNoopWindowOwnershipPorts } from './window-ownership-validation'

export function readyWindowPorts(): WindowOwnershipPorts['windows'] {
  return {
    ...createNoopWindowOwnershipPorts().windows,
    isLive: () => true,
    isReady: () => true,
    openWindow: () => true,
    waitUntilReady: async () => true
  }
}

export function restartCatalog(rows?: readonly Worktree[]) {
  return {
    ...createNoopWindowOwnershipPorts().catalog,
    getRestoreCatalogSnapshot: () => ({
      registeredProjects: new Set(['repo-1', 'repo-2'].map((id) => projectIdentityOf('local', id))),
      existingFolderWorkspaces: new Set<WorkspaceIdentity>()
    }),
    hasProject: () => true,
    findWorkspaceRow: (hostId: ExecutionHostId, key: string) => ({
      exists: rows?.some((row) => row.hostId === hostId && row.id === key) ?? true,
      isArchived: false
    })
  }
}

export function restoreRecord(windowKey: string, ...claims: Stage1WindowClaim[]) {
  const first = claims[0]
  const activeWorkspace =
    first.kind === 'workspace' ? { hostId: first.hostId, workspaceKey: first.workspaceKey } : null
  const view = { activeWorkspace, activeRepoId: first.kind === 'project' ? first.repoId : null }
  return { windowKey, kind: first.kind, payload: { v, claims, view } }
}

export const OWNERSHIP_TEST_HOST: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
export const REPO_A = 'repo-a'
export const REPO_B = 'repo-b'
export const WS_1 = `${REPO_A}::/work/a1`
export const WS_2 = `${REPO_A}::/work/a2`
export const WS_3 = `${REPO_B}::/work/b1`
export const BOT_1_HOME = folderWorkspaceKey('fw-bot-1')
export const BOT_2_HOME = folderWorkspaceKey('fw-bot-2')

export function makeOwnershipRow(
  id: string,
  repoId: string,
  overrides: Partial<Worktree> = {}
): Worktree {
  return {
    id,
    repoId,
    hostId: OWNERSHIP_TEST_HOST,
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

export const wsClaim = (workspaceKey: string): WorkspaceWindowClaim => ({
  kind: 'workspace',
  hostId: OWNERSHIP_TEST_HOST,
  workspaceKey
})

export const botClaim = (botId: string, homeWorkspaceKey: string): BotWindowClaim => ({
  kind: 'bot',
  hostId: OWNERSHIP_TEST_HOST,
  homeWorkspaceKey,
  botId
})

export function createWindowOwnershipTestHarness(options: {
  rows: Worktree[]
  lineageById?: Record<string, WorktreeLineage>
  folderRecordOf?: FolderLineageRecordOf<Worktree>
  bots?: readonly { botId: string; homeKey: string }[]
  describeClaimTitle?: (claim: WindowClaim) => string | null
}) {
  const { rows } = options
  const bots = options.bots ?? [
    { botId: 'bot-1', homeKey: BOT_1_HOME },
    { botId: 'bot-2', homeKey: BOT_2_HOME }
  ]
  const botHomeSet = new Set(bots.map((b) => b.homeKey))
  const liveWindows = new Set<string>([MAIN_WINDOW_KEY])
  const readyWindows = new Set<string>([MAIN_WINDOW_KEY])
  const closedWindows: string[] = []
  const openedWindows: { kind: string; windowKey: string; claims?: readonly WindowClaim[] }[] = []
  let mainReopenCount = 0
  const mainOpens: boolean[] = []
  const persisted = new Map<string, WindowOwnershipPayload>()
  const ptyHolders = new Map<string, string>()
  const focused: { windowKey: string; mode: string }[] = []
  const selected: {
    windowKey: string
    ref: WindowWorkspaceRef
    providesInitialSurface?: boolean
  }[] = []
  let mainFront: WindowWorkspaceRef | null = null
  let onRequestRelease: ((windowKey: string) => Promise<void> | void) | null = null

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
      openMainWindow: (opts) => {
        mainOpens.push(opts?.inBackground === true)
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
      focusWindow: (windowKey, mode) => {
        focused.push({ windowKey, mode })
        return true
      },
      selectWorkspace: (windowKey, ref, opts) => {
        selected.push({
          windowKey,
          ref,
          ...(opts?.providesInitialSurface ? { providesInitialSurface: true } : {})
        })
      },
      requestRelease: async (windowKey, req) => {
        await onRequestRelease?.(windowKey)
        return { transferId: req.transferId, heldInput: {} }
      },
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
    layout: { publishOwnerChange: () => {} },
    persistence: {
      setWindowPayload: (key, payload) => {
        persisted.set(key, payload)
      },
      clearWindowPayload: (key) => {
        persisted.delete(key)
      }
    },
    catalog: {
      getMembershipInput: () => ({
        rows,
        ...(options.lineageById ? { lineageById: options.lineageById } : {}),
        ...(options.folderRecordOf ? { folderRecordOf: options.folderRecordOf } : {})
      }),
      getRestoreCatalogSnapshot: () => ({
        registeredProjects: new Set([
          projectIdentityOf(OWNERSHIP_TEST_HOST, REPO_A),
          projectIdentityOf(OWNERSHIP_TEST_HOST, REPO_B)
        ]),
        existingFolderWorkspaces: new Set(
          bots.map((b) => workspaceIdentityOf(OWNERSHIP_TEST_HOST, b.homeKey))
        ),
        existingBotIdsByHome: new Map(
          bots.map((b) => [workspaceIdentityOf(OWNERSHIP_TEST_HOST, b.homeKey), b.botId])
        )
      }),
      hasProject: (_hostId, repoId) => repoId === REPO_A || repoId === REPO_B,
      hasBot: (_hostId, homeKey, botId) =>
        bots.some((b) => b.homeKey === homeKey && b.botId === botId),
      isBotHome: (_hostId, wsKey) => botHomeSet.has(wsKey),
      findWorkspaceRow: (_hostId, wsKey) => {
        if (wsKey === FLOATING_TERMINAL_WORKTREE_ID) {
          return { exists: true, isArchived: false, isFloating: true }
        }
        const found = rows.find((r) => r.id === wsKey)
        if (!found) {
          return { exists: false, isArchived: false }
        }
        return { exists: true, isArchived: found.isArchived, instanceId: found.instanceId }
      },
      getMainActiveWorkspace: () => mainFront,
      getMainActiveRepoId: () => null,
      ...(options.describeClaimTitle ? { describeClaimTitle: options.describeClaimTitle } : {})
    }
  }

  return {
    service: new WindowOwnershipService(ports),
    rows,
    liveWindows,
    readyWindows,
    getMainReopenCount: () => mainReopenCount,
    /** Per reopen of main, whether it was asked to stay in the background. */
    mainOpens,
    closedWindows,
    openedWindows,
    persisted,
    ptyHolders,
    focused,
    selected,
    setMainFront: (workspaceKey: string) => {
      mainFront = { hostId: OWNERSHIP_TEST_HOST, workspaceKey }
    },
    setOnRequestRelease: (fn: ((windowKey: string) => Promise<void> | void) | null) => {
      onRequestRelease = fn
    }
  }
}
