/**
 * The WSL move driver's production ports: the profile store, the runtime's live terminals, the hook
 * server's agent status, the daemon, the window and the distro's WSL host. Built per call, and only
 * after the internal WSL hosts gate is checked.
 */
import { decodeSavedLocalPtyId } from '#shared/terminal/pty/lifecycle/pty-session-id-format'
import { randomUUID } from 'node:crypto'
import { app } from 'electron'
import {
  WSL_MOVE_PROGRESS_CHANNEL,
  type WslMoveProgressEvent
} from '../../../shared/wsl-move/wsl-move-driver-types'
import { currentWslMoveOrchestrator } from './wsl-move-orchestrator-start'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { getDaemonHistoryDir } from '../../daemon/launch/daemon-launch-paths'
import { HistoryReader } from '../../daemon/history/restoration/history-reader'
import type { Store } from '../../persistence/loading-store/store'
import { exportWslMoveManifest } from '../../persistence/moving-wsl-projects/manifest-scope/wsl-move-manifest-export'
import { runGatedWslMoveDesktopRewritePass } from '../../persistence/moving-wsl-projects/desktop-state/wsl-move-desktop-rewrite'
import { wslMovedChatSource } from '../../persistence/moving-wsl-projects/desktop-state/wsl-moved-chat-record-lookup'
import { setWslMoveSavedTextKeeper } from '../../persistence/moving-wsl-projects/desktop-state/wsl-move-rewrite-step'
import type { WslMoveCutover } from '../../../shared/wsl-move/wsl-move-cutover'
import { keepWslMoveUnsavedEdits } from '../../persistence/moving-wsl-projects/desktop-state/wsl-move-unsaved-edits'
import { ensureWslMoveStartupRegisteredInMain } from '../../persistence/moving-wsl-projects/startup/wsl-move-main-registration'
import type { WslMoveDriverDeps } from '../../persistence/moving-wsl-projects/execution/wsl-move-driver-ports'
import { wslMoveSleepFailures } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-sleep-failures'
import {
  collectWslMoveGateInputs,
  listWslMovePanes,
  type WslMoveGateFactSources
} from '../../persistence/moving-wsl-projects/quiescence/wsl-move-gate-facts'
import { classifyWslGuestPaneForeground } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-guest-foreground'
import {
  listWslMoveSleptSessionPanes,
  readWslMoveSleptScrollbackFromHistory,
  withSleptSessionPanes,
  wslMoveTabTitle,
  wslMoveSleptSpoolRoot
} from '../../persistence/moving-wsl-projects/terminal-state/wsl-move-slept-scrollback'
import { holdsUnsavedText } from '../../persistence/moving-wsl-projects/terminal-state/wsl-move-unsaved-text'
import { wslMoveOpenableTabs } from '../../persistence/moving-wsl-projects/manifest-scope/wsl-move-openable-tabs'
import { wslMoveSessionFocus } from '../../persistence/moving-wsl-projects/terminal-state/wsl-move-session-rewrite'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { scheduleWslMoveRewriteRetry } from '../../persistence/moving-wsl-projects/cutover-recovery/wsl-move-rewrite-retry'
import { captureWslMoveRestoreHints } from '../../persistence/moving-wsl-projects/terminal-state/wsl-move-restore-hints'
import {
  isWslMoveProjectFenced,
  wslMoveProjectRefForWorkspace
} from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { buildWslMoveShellHistoryBlobs } from '../../persistence/moving-wsl-projects/terminal-state/wsl-move-shell-history-blobs'
import { inspectPtyProviderProcessForRenderer } from '../../providers/pty/process-inspection'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { getWorktreeMirrorDistro } from '../../workspaces/execution-host/project-runtime-git-options'
import { appRendererWindows, mainWindowWebContents } from '../../window/app-window-registry'
import { sendToMainWindow } from '../../window/app-window-routing'
import { holdForTerminalStarts } from './wsl-move-terminal-starts-hold'
import { readWslMoveBlockingChats } from './wsl-move-blocking-chats'
import { readWslMoveDispatchRows } from './wsl-move-dispatch-rows'
import {
  listWslMoveLiveSessions,
  proveWslMoveExitedInApp,
  wslMoveTerminalName
} from './wsl-move-exit-proof-wiring'
import { checkWslMoveDistroNow } from './wsl-move-distro-identity'
import { registerWslMoveHandlers } from './wsl-move-handlers'
import { registerWslMoveKeptEditsHandler } from './wsl-move-kept-edits-handler'
import { wslMoveMappedDrivePorts } from './wsl-move-mapped-drive-ports'
import {
  readWslFoldersAbsent,
  readWslFoldersPresent,
  readWslRealFolders
} from './wsl-move-new-host-folders'
import { registerWslMoveWorktreeRepairHandler } from './wsl-move-worktree-repair-handler'
import { registerWslMoveStayingHandOver } from './wsl-move-staying-hand-over-wiring'
import { registerWslMoveOrchestrator } from './wsl-move-orchestrator-wiring'
import { readWslMovePaneShellCwds } from './wsl-move-pane-shell-cwds'
import { PhoneHoldStart } from './wsl-move-phone-hold-start'
import {
  phoneHoldKeepingBridgeOnline,
  type PairedDevicesSource
} from './wsl-move-phone-hold-online'
import { relayedPhoneHold } from './wsl-move-relayed-phones'
import { onWslBridgeBackOnline } from '../../wsl/host-lifecycle/wsl-bridge-back-online'
import type { WslMoveHostConnectMode } from './wsl-move-host-connect'
import { connectWslMoveHost } from './wsl-move-host-wiring'
import {
  leaveSettingsForWslMoveReload,
  wslMoveReloadableWindow
} from './wsl-move-reloadable-window'
import {
  setWslMoveReloadLanding,
  setWslMoveReloadableWindows
} from '../../persistence/moving-wsl-projects/quiescence/wsl-move-window-write-hold'
import { wslMovedWindowItems } from '../../persistence/moving-wsl-projects/desktop-state/wsl-move-window-items'
import { makeTerminalScrollbackSnapshotRef } from '../../pty/scrollback/terminal-scrollback-snapshots'
import { pauseWorkspacesForProjectMove } from '../../window/renderer-relays/project-move-pause'
import {
  resumeProjectMovePausedWorkspaces,
  secondWindowTitleOfTab,
  windowsDrawingWorkspace
} from './wsl-move-workspace-windows'
import { readWslGuestProcessTable } from '../../wsl/execution/wsl-guest-process-table'
import { readWslDistroRunningState } from '../../wsl/discovery/wsl-background-distro-gate'
import { isWslDistroRegistered } from '../../wsl/discovery/wsl-distro-registry-id'
import { ptyPaneKey } from '../../pty/pane/key-state'
import { tryGetProviderForPty } from '../../providers/pty/registry'
const unsavedEditsKeeper =
  (store: Store, runtime: OrcaRuntimeService, userDataPath: string) =>
  (cutover: WslMoveCutover): void =>
    keepWslMoveUnsavedEdits(
      store,
      runtime.parts.layout.remoteServerLayouts.partitions.overlay,
      userDataPath,
      cutover
    )

const isMainWindow = (senderId: number): boolean => mainWindowWebContents()?.id === senderId

/** The move's IPC handlers; its driver reads every move dependency from this module. */
export function registerWslMoveWiring(
  store: Store,
  runtime: OrcaRuntimeService,
  pairedDevices: PairedDevicesSource
): void {
  const holdStart = new PhoneHoldStart(app.getPath('userData'))
  const phoneHold = () => relayedPhoneHold(pairedDevices.list(), Date.now(), holdStart)
  const moveDeps = (hostConnect: WslMoveHostConnectMode): WslMoveDriverDeps => ({
    ...createWslMoveDriverDeps(store, runtime, hostConnect, 'move'),
    relayedPhonesLoseProjects: () => phoneHold() === 'relayed-phone'
  })
  setWslMoveReloadableWindows(() =>
    appRendererWindows().map(({ window, trust }) => {
      const reloadable = wslMoveReloadableWindow(window.webContents)
      return trust === 'activity'
        ? {
            ...reloadable,
            lockAndSave: () => Promise.resolve({ saved: true, unsavedFiles: [] }),
            unsavedFiles: () => Promise.resolve([])
          }
        : reloadable
    })
  )
  setWslMoveReloadLanding(() => {
    leaveSettingsForWslMoveReload(store)
    // Else a second window reopens on ids that are gone from here, and so empty.
    runtime.parts.window.windowOwnership.remapItems(wslMovedWindowItems(app.getPath('userData')))
  })
  setWslMoveSavedTextKeeper(unsavedEditsKeeper(store, runtime, app.getPath('userData')))
  registerWslMoveStayingHandOver(store, runtime)
  registerWslMoveHandlers(
    () => app.getPath('userData'),
    isMainWindow,
    () => moveDeps('user'),
    () => store.getSettings()
  )
  registerWslMoveWorktreeRepairHandler(store, isMainWindow)
  registerWslMoveKeptEditsHandler(store, runtime, () => app.getPath('userData'), isMainWindow)
  registerWslMoveOrchestrator(
    store,
    moveDeps,
    phoneHoldKeepingBridgeOnline(phoneHold, pairedDevices.settled)
  )
  onWslBridgeBackOnline(() => runtime.parts.restoredPanes.startPanesRefusedOffline())
}

/** The sleeps moves made, by workspace, never one the user made; kept across runs, since a refused move leaves workspaces asleep. */
const sleepsByMoves = new Map<string, number>()

export function createWslMoveDriverDeps(
  store: Store,
  runtime: OrcaRuntimeService,
  hostConnect: WslMoveHostConnectMode,
  /** 'pause-only': no exit check follows, as in the drive-path conversion. */
  use: 'move' | 'pause-only'
): WslMoveDriverDeps {
  const { wslMoveTerminals } = runtime.parts.hostMoves
  const userDataPath = app.getPath('userData')
  ensureWslMoveStartupRegisteredInMain(userDataPath, store)
  const facts: WslMoveGateFactSources = {
    listTerminals: (workspaceIds) => wslMoveTerminals.list(workspaceIds),
    liveSessions: (scope) => listWslMoveLiveSessions(store.getWorkspaceSession(), scope, use),
    paneKeyForPty: (ptyId) => ptyPaneKey.get(ptyId) ?? wslMoveTerminals.paneKeyForPty(ptyId),
    isStarting: (ptyId) => wslMoveTerminals.isStarting(ptyId),
    hasNoTab: (ptyId, paneKey) => wslMoveTerminals.hasNoTab(ptyId, paneKey),
    inspect: async (ptyId) => {
      const provider = tryGetProviderForPty(ptyId)
      if (!provider) {
        throw new Error('terminal_gone')
      }
      // After a relaunch, a pane the window has not reopened is still live in the daemon.
      return inspectPtyProviderProcessForRenderer(provider, ptyId, {
        scanChildProcesses: true,
        includeUnattached: true
      })
    },
    agentRows: (paneKey) => agentHookServer.getStatusSnapshotForPane(paneKey),
    ...(process.platform === 'win32'
      ? {
          guestForegrounds: async (distro: string, paneKeys: readonly string[]) => {
            const rows = await readWslGuestProcessTable(distro)
            if (!rows) {
              console.warn('[wsl-move] Could not list processes in', distro)
            }
            // Empty means the distro still reads as stopped, not that a live terminal has no shell.
            if (!rows?.length) {
              return new Map()
            }
            return new Map(paneKeys.map((key) => [key, classifyWslGuestPaneForeground(rows, key)]))
          }
        }
      : {}),
    scrollbackBytes: async (tabId, leafId) =>
      (await store.parts.sessions.statTerminalScrollbackSnapshotSize(
        makeTerminalScrollbackSnapshotRef(tabId, leafId)
      )) ?? 0,
    chats: (workspaceIds) => readWslMoveBlockingChats(runtime, workspaceIds),
    automationRuns: () => store.listAutomationRuns(),
    dispatches: () =>
      readWslMoveDispatchRows(runtime.parts.orchestration.getExistingOrchestrationDb())
  }
  const pausedByThisRun = new Set<string>()
  const terminalName = (sessionId: string): string | null =>
    wslMoveTerminalName(store.getWorkspaceSession(), sessionId, (worktreeId, tabId) =>
      secondWindowTitleOfTab(runtime, worktreeId, tabId)
    )
  return {
    userDataPath,
    readCatalog: () => ({
      repos: store.getRepos(),
      folderWorkspaces: store.getFolderWorkspaces(),
      projectGroups: store.getProjectGroups(),
      savedTabs: wslMoveOpenableTabs(store),
      gitDistroOf: (repo) => getWorktreeMirrorDistro(store, repo)
    }),
    connectHost: (distro) => connectWslMoveHost(userDataPath, distro, hostConnect),
    isDistroRegistered: (distro, distroGuid) => isWslDistroRegistered(distro, distroGuid),
    checkDistro: (distro) => checkWslMoveDistroNow(userDataPath, distro),
    exportManifest: (request) => exportWslMoveManifest(store, request),
    crossProjectRows: () => ({
      automations: store.listAutomations(),
      runs: store.listAutomationRuns(),
      lineage: [
        ...Object.values(store.getAllWorktreeLineage()).map((row) => ({
          child: row.worktreeId,
          parent: row.parentWorktreeId
        })),
        ...Object.values(store.getAllWorkspaceLineage()).map((row) => ({
          child: row.childWorkspaceKey,
          parent: row.parentWorkspaceKey
        }))
      ]
    }),
    ...wslMoveMappedDrivePorts(store),
    foldersPresent: readWslFoldersPresent,
    realFolders: readWslRealFolders,
    foldersAbsent: readWslFoldersAbsent,
    gateInputs: (scope) => collectWslMoveGateInputs(facts, scope),
    refreshTerminals: () => wslMoveTerminals.refresh(),
    listPanes: (scope) => listWslMovePanes(facts, scope),
    settleTerminalStarts: (workspaceIds, distro) =>
      holdForTerminalStarts(workspaceIds, distro, hostConnect === 'automatic'),
    ...(process.platform === 'win32' ? { shellCwds: readWslMovePaneShellCwds } : {}),
    sessionFocus: () => wslMoveSessionFocus(store.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID)),
    sleptSessionPanes: (workspaceIds, reported) =>
      listWslMoveSleptSessionPanes(store.getWorkspaceSession(), workspaceIds, reported),
    holdsUnsavedText: (file) =>
      holdsUnsavedText(store.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID), file),
    quiesce: {
      sleepWorkspaces: async (workspaceIds, pausedIds) => {
        const sleepOf = (id: string) => wslMoveTerminals.sleepGeneration(id)
        const notByUser = workspaceIds.filter((id) =>
          [undefined, sleepsByMoves.get(id)].includes(sleepOf(id))
        )
        for (const id of workspaceIds) {
          pausedByThisRun.add(id)
        }
        // Main's pause barrier: keeps browser tabs and waits for each window's session to persist.
        const outcomes = await pauseWorkspacesForProjectMove(
          (worktreeId) => windowsDrawingWorkspace(runtime, worktreeId),
          {
            sleepWorkspaces: (request) =>
              runtime.parts.workspaces.sleepWorkspaces({
                ...request,
                savedIfUnlisted: use === 'move'
              })
          },
          workspaceIds
        ).finally(() => {
          for (const id of notByUser) {
            const generation = sleepOf(id)
            if (generation !== undefined) {
              sleepsByMoves.set(id, generation)
            }
          }
        })
        const slept = await wslMoveSleepFailures(outcomes, {
          store,
          pausedIds,
          stopChats: (worktreeId) => runtime.parts.workspaces.stopLocalWorkspaceChats(worktreeId),
          exitCheckFollows: use === 'move',
          distroRunningState: (distro) =>
            readWslDistroRunningState(distro, { startedAfter: performance.now() }),
          refreshTerminals: () => wslMoveTerminals.refreshAfterSleep(),
          hasLiveTerminal: (worktreeId) => wslMoveTerminals.list([worktreeId]).length > 0
        })
        if (slept.failedWorktreeIds.length > 0) {
          console.warn(
            '[wsl-move] Sleep left workspaces awake:',
            outcomes.filter((outcome) => slept.failedWorktreeIds.includes(outcome.worktreeId))
          )
        }
        return slept.missingWorkspaceReason === 'terminal_running'
          ? {
              ...slept,
              terminalNames: wslMoveTerminals
                .list(slept.failedWorktreeIds)
                .flatMap(({ ptyId }) => terminalName(decodeSavedLocalPtyId(ptyId)) ?? [])
            }
          : slept
      },
      livePtyIds: (workspaceIds) =>
        wslMoveTerminals.list(workspaceIds).map((terminal) => terminal.ptyId),
      terminalName,
      captureRestoreHints: (panes, distro, mappedDrives) =>
        captureWslMoveRestoreHints(
          new HistoryReader(getDaemonHistoryDir()),
          panes,
          distro,
          mappedDrives
        ),
      proveExited: (scope) =>
        proveWslMoveExitedInApp(store, scope, terminalName, () =>
          [...scope.workspaceKeys].every((key) =>
            isWslMoveProjectFenced(store, wslMoveProjectRefForWorkspace(key))
          )
        )
    },
    snapshots: store.parts.orcadSourceExport,
    sleptScrollback: (panes, distro, migrationId, workspaceIds, reported, mappedDrives) =>
      readWslMoveSleptScrollbackFromHistory(
        new HistoryReader(getDaemonHistoryDir()),
        withSleptSessionPanes(
          panes,
          listWslMoveSleptSessionPanes(store.getWorkspaceSession(), workspaceIds, reported)
        ),
        distro,
        wslMoveSleptSpoolRoot(userDataPath, migrationId),
        (tabId) => wslMoveTabTitle(store.getWorkspaceSession(), tabId),
        () => new Date(),
        mappedDrives
      ),
    shellHistory: (distro, worktrees) => buildWslMoveShellHistoryBlobs({ distro, worktrees }),
    keepUnsavedEdits: unsavedEditsKeeper(store, runtime, userDataPath),
    // The pass reloads the window it held at commit (wsl-move-window-write-hold.ts).
    finishOnDesktop: async () => {
      await runGatedWslMoveDesktopRewritePass({ userDataPath })
      for (const [id, generation] of sleepsByMoves) {
        // An earlier run may have paused a workspace whose move this one finishes.
        if (pausedByThisRun.has(id) || wslMovedChatSource(id) !== null) {
          wslMoveTerminals.forgetSleep(id, generation)
          sleepsByMoves.delete(id)
        }
      }
      // A step the host could not take yet (automations back on) retries in this run too.
      scheduleWslMoveRewriteRetry(userDataPath)
    },
    progress: (event: WslMoveProgressEvent) => {
      sendToMainWindow(WSL_MOVE_PROGRESS_CHANNEL, event)
    },
    noteUnlistedWorkspaces: (distro, names) =>
      currentWslMoveOrchestrator()?.noteUnlistedWorkspaces(distro, names),
    resumePausedWorkspaces: (when) => resumeProjectMovePausedWorkspaces(pausedByThisRun, when),
    newMigrationId: () => randomUUID(),
    now: () => new Date()
  }
}
