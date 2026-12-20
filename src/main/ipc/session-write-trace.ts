import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../shared/orca-profiles/constants'
import { MAIN_WINDOW_KEY } from '../../shared/window-ownership/window-claims'
import { parseTerminalSurfaceCloseTarget } from '../../shared/workspace-layout/terminal-surfaces/terminal-surface-close-target'
import type { PureClientDesktopOverlayPatch } from '../../shared/workspace-session/pure-client-desktop-overlay'
import type { WorkspaceSessionState } from '../../shared/workspace-session/workspace-session-state-types'
import { markAgentLaunchesClosedByUser } from '../agent-launch/agent-launch-pane-attachment'
import { startSpan } from '../observability/tracer'
import {
  windowWriteTraceAttributes,
  type WindowWriteAttribution
} from '../observability/window-write-attribution'
import type { Store } from '../persistence/loading-store/store'
import {
  isHiddenRetainedSourceSessionHostId,
  visibleSessionHostIds
} from '../persistence/migrating-orcad-catalog/retained-source/orcad-retained-source-session'
import { isFrozenOrcadSourceSessionPartition } from '../persistence/migrating-orcad-catalog/source/catalog/orcad-source-visibility'
import { isWslMoveWindowWriteHeld } from '../persistence/moving-wsl-projects/quiescence/wsl-move-window-write-hold'
import { refusesWindowWrites } from '../persistence/window-session-write'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { applyRemoteDesktopOverlayPatch } from '../runtime/workspace-layout/remote-server-overlay-drafts'

export function isSessionPartitionFenced(
  store: Store,
  runtime: OrcaRuntimeService,
  hostId?: string | null
): boolean {
  return (
    refusesWindowWrites(hostId) ||
    isFrozenOrcadSourceSessionPartition(store, hostId) ||
    Boolean(runtime.remoteServerLayouts?.isRuntimePartitionFrozen(hostId)) ||
    isWslMoveWindowWriteHeld()
  )
}
import { projectWindowSessionForRead } from '../runtime/window-ownership/window-view-session-read-projection'
import { hasFullTrustWindow, windowOfSender } from '../window/app-window-registry'

export type SessionWriteTraceOp =
  | 'set'
  | 'patch'
  | 'patch-entries'
  | 'close-terminal-surface'
  | 'shutdown-stage'

export function resolveFullWindowSender(event: IpcMainInvokeEvent): WindowWriteAttribution | null {
  const sender = event?.sender ? windowOfSender(event.sender) : null
  if (sender) {
    return sender.trust === 'full'
      ? {
          windowKey: sender.windowKey,
          windowKind: sender.kind,
          webContentsId: sender.webContentsId
        }
      : null
  }
  // When no full window is registered yet (e.g. unit harness without a BrowserWindow), preserve main behavior.
  return hasFullTrustWindow()
    ? null
    : {
        windowKey: MAIN_WINDOW_KEY,
        ...(typeof event?.sender?.id === 'number' ? { webContentsId: event.sender.id } : {})
      }
}

export function recordSessionWriteTrace(params: {
  readonly op: SessionWriteTraceOp
  readonly hostId?: string | null
  readonly outcome: 'applied' | 'unchanged' | 'skipped' | 'refused'
  readonly sender: WindowWriteAttribution | null
  readonly rejectedForeign?: boolean
}): void {
  const partitionKind =
    parseExecutionHostId(normalizeExecutionHostId(params.hostId) ?? LOCAL_EXECUTION_HOST_ID)
      ?.kind ?? 'local'
  const span = startSpan('persistence.session-write', {
    attributes: {
      kind: 'persistence',
      'session.op': params.op,
      'session.partitionKind': partitionKind,
      'session.outcome': params.outcome,
      ...(params.rejectedForeign ? { 'session.rejectedForeign': true } : {}),
      ...windowWriteTraceAttributes(params.sender ?? undefined)
    }
  })
  span.end()
}

// Window saves cannot shrink main-owned membership; closes must commit explicitly from the owning window.
export function registerSessionCloseTerminalSurfaceHandler(runtime: OrcaRuntimeService): void {
  ipcMain.handle(
    'session:close-terminal-surface',
    (event, args: { worktreeId?: unknown; target?: unknown; reason?: unknown } | undefined) => {
      const sender = resolveFullWindowSender(event)
      const target = parseTerminalSurfaceCloseTarget(args?.target)
      if (typeof args?.worktreeId !== 'string' || !target) {
        throw new Error('invalid_terminal_surface')
      }
      if (!sender) {
        recordSessionWriteTrace({
          op: 'close-terminal-surface',
          outcome: 'refused',
          sender,
          rejectedForeign: true
        })
        return
      }
      if (
        runtime.windowOwnership?.groups &&
        typeof runtime.resolveWorkspaceIdentity === 'function'
      ) {
        const ws = runtime.resolveWorkspaceIdentity(args.worktreeId)
        const tabOwner = runtime.windowOwnership.groups.ownerOfTab(ws, target.tabId)
        if (tabOwner !== sender.windowKey) {
          recordSessionWriteTrace({
            op: 'close-terminal-surface',
            outcome: 'refused',
            sender,
            rejectedForeign: true
          })
          return
        }
      }
      const reason = args.reason === 'cleanup' ? 'cleanup' : 'user'
      if (reason === 'user') {
        markAgentLaunchesClosedByUser(args.worktreeId, target)
      }
      recordSessionWriteTrace({
        op: 'close-terminal-surface',
        outcome: 'applied',
        sender
      })
      return runtime.closeTerminalSurfaceFromRenderer({
        worktreeId: args.worktreeId,
        target,
        reason
      })
    }
  )
}

export function registerSessionReadAndFlushHandlers(
  store: Store,
  runtime: OrcaRuntimeService,
  noteHydrated: (windowKey: string, session: WorkspaceSessionState) => void
): void {
  // Optional hostId preserves local-partition behavior for older renderers.
  ipcMain.handle(
    'session:get',
    async (
      event,
      hostId?: string | null,
      options?: {
        readonly workspaceKeys?: readonly string[]
        readonly deferHydrationConfirm?: boolean
      } | null
    ) => {
      await runtime.windowOwnership?.ready

      await runtime.remoteServerLayouts?.partitions.ready()

      if (refusesWindowWrites(hostId) || isHiddenRetainedSourceSessionHostId(store, hostId)) {
        return getDefaultWorkspaceSession()
      }
      const stored = store.getWorkspaceSession(hostId)
      const lastSeen = runtime.remoteServerLayouts?.partitions.readLastSeenSession(hostId, stored)
      const session = lastSeen ?? stored
      const senderWindowKey = resolveFullWindowSender(event)?.windowKey ?? null
      const requestedWorkspaceKeys = Array.isArray(options?.workspaceKeys)
        ? options.workspaceKeys.filter(
            (key): key is string => typeof key === 'string' && key.length > 0
          )
        : null
      if (!senderWindowKey || !runtime.windowOwnership) {
        return session
      }
      const projected = projectWindowSessionForRead(
        session,
        hostId,
        senderWindowKey,
        (ws) => runtime.windowOwnership.ownerOf(ws),
        runtime.windowOwnership.hasSecondaryClaims(),
        runtime.windowOwnership.getWindowView(senderWindowKey),
        (windowKey, ws) => runtime.windowOwnership.shareOf(windowKey, ws),
        requestedWorkspaceKeys ? new Set(requestedWorkspaceKeys) : undefined
      )
      noteHydrated(senderWindowKey, projected)
      // Scoped move-in reads and deferred-confirm reads keep unhydrated protection armed until the
      // renderer confirms apply via `session:confirm-rehydration`.
      if (!requestedWorkspaceKeys && options?.deferHydrationConfirm !== true) {
        runtime.windowOwnership.runtimeRehydration?.markPartitionHydrated(senderWindowKey, hostId)
      }
      return projected
    }
  )

  // Repo catalogs omit folder-only SSH hosts; enumerate session partitions directly (#12723).
  ipcMain.handle('session:list-host-ids', async () => {
    await runtime.remoteServerLayouts?.partitions.ready()

    const hostIds = store.getWorkspaceSessionHostIds()
    const lastSeenHostIds = runtime.remoteServerLayouts?.partitions.listLastSeenHostIds() ?? []
    const combined =
      lastSeenHostIds.length > 0 ? [...new Set([...hostIds, ...lastSeenHostIds])] : hostIds
    return visibleSessionHostIds(store, combined)
  })
  ipcMain.handle(
    'session:set-pure-client-frozen',
    async (event, environmentId: string, frozen: boolean): Promise<boolean> => {
      if (typeof environmentId !== 'string' || !environmentId) {
        return false
      }
      const sender = resolveFullWindowSender(event)
      if (!sender) {
        return false
      }
      await runtime.remoteServerLayouts?.partitions.ready()
      const hostId = toRuntimeExecutionHostId(environmentId)
      return (
        runtime.remoteServerLayouts?.setHandoverSettled(
          environmentId,
          Boolean(frozen),
          store.getWorkspaceSession(hostId),
          sender.windowKey
        ) ?? false
      )
    }
  )
  ipcMain.handle('session:list-pure-client-frozen', async () => {
    await runtime.remoteServerLayouts?.partitions.ready()
    return runtime.remoteServerLayouts?.partitions.listFrozenEnvironmentIds() ?? []
  })
  ipcMain.handle(
    'session:save-pure-client-desktop-overlay',
    async (event, environmentId: string, patch: PureClientDesktopOverlayPatch) => {
      if (
        typeof environmentId === 'string' &&
        environmentId &&
        patch &&
        typeof patch === 'object'
      ) {
        const sender = resolveFullWindowSender(event)
        if (!sender) {
          return
        }
        await runtime.remoteServerLayouts?.partitions.ready()
        if (runtime.remoteServerLayouts) {
          applyRemoteDesktopOverlayPatch(
            runtime.remoteServerLayouts,
            environmentId,
            sender.windowKey,
            patch
          )
        }
      }
    }
  )
  // Lifecycle success requires durable writes; Store.flush only logs failures.
  ipcMain.handle('session:flush', () => store.flushPendingOrThrowAsync({ trackedOnly: true }))
  ipcMain.handle(
    'session:confirm-rehydration',
    (event, hostId?: string | null, workspaceKeys?: readonly string[] | null) => {
      const senderWindowKey = resolveFullWindowSender(event)?.windowKey ?? null
      if (!senderWindowKey || !runtime.windowOwnership || !Array.isArray(workspaceKeys)) {
        return
      }
      const keys = workspaceKeys.filter(
        (key): key is string => typeof key === 'string' && key.length > 0
      )
      runtime.windowOwnership.runtimeRehydration?.markWorkspacesHydrated?.(
        senderWindowKey,
        hostId,
        keys
      )
    }
  )
  ipcMain.handle('session:release-rehydration-barrier', (event, hostId?: string | null) => {
    const senderWindowKey = resolveFullWindowSender(event)?.windowKey ?? null
    if (!senderWindowKey || !runtime.windowOwnership) {
      return
    }
    runtime.windowOwnership.runtimeRehydration?.releasePartition(
      senderWindowKey,
      hostId,
      'renderer-rehydration-failed'
    )
  })
  ipcMain.handle(
    'session:read-terminal-scrollback',
    (_event, args: { ref?: unknown } | undefined) =>
      typeof args?.ref === 'string' ? store.readTerminalScrollbackSnapshotAsync(args.ref) : null
  )
}
