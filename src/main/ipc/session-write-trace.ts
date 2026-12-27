import type { createEditorHolds } from './editor-draft-holds'
import type { IpcMainInvokeEvent } from 'electron'
import { toRuntimeExecutionHostId } from '../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../shared/orca-profiles/constants'
import { MAIN_WINDOW_KEY } from '../../shared/window-ownership/window-claims'
import { parseTerminalSurfaceCloseTarget } from '../../shared/workspace-layout/terminal-surfaces/terminal-surface-close-target'
import type { PureClientDesktopOverlayPatch } from '../../shared/workspace-session/pure-client-desktop-overlay'
import type { WorkspaceSessionState } from '../../shared/workspace-session/workspace-session-state-types'
import { markAgentLaunchesClosedByUser } from '../agent-launch/agent-launch-pane-attachment'
import {
  recordSessionWriteTrace,
  type SessionWriteTraceOp
} from '../observability/session-write-trace'
import type { WindowWriteAttribution } from '../observability/window-write-attribution'
import type { Store } from '../persistence/loading-store/store'
import {
  readyChangedSourceSessions,
  withoutMovedSourceRows
} from '../persistence/migrating-orcad-catalog/retained-source/orcad-changed-source-session'
import {
  isHiddenRetainedSourceSessionHostId,
  visibleSessionHostIds
} from '../persistence/migrating-orcad-catalog/retained-source/orcad-retained-source-session'
import { isFrozenOrcadSourceSessionPartition } from '../persistence/migrating-orcad-catalog/source/catalog/orcad-source-visibility'
import {
  isWslMoveUnsavedTextSaved,
  isWslMoveWindowWriteHeld
} from '../persistence/moving-wsl-projects/quiescence/wsl-move-window-write-hold'
import { refusesWindowWrites } from '../persistence/window-session-write'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  applyRemoteDesktopOverlayPatch,
  runtimeEnvIdOf
} from '../runtime/workspace-layout/remote-server-overlay-drafts'
import { projectWindowSessionForRead } from '../runtime/window-ownership/window-view-session-read-projection'
import { reopenedTextsSchema } from '../../shared/workspace-session/recovered-text'
import { forgettableWaitingTexts } from '../persistence/restoring-sessions/missing-workspace-unsaved-texts'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'

export type SessionSenderResolver = (event: IpcMainInvokeEvent) => WindowWriteAttribution | null

export const defaultMainSessionSender: SessionSenderResolver = (event) => ({
  windowKey: MAIN_WINDOW_KEY,
  ...(typeof event?.sender?.id === 'number' ? { webContentsId: event.sender.id } : {})
})

export function isSessionPartitionFenced(
  store: Store,
  runtime: OrcaRuntimeService,
  hostId?: string | null
): boolean {
  return (
    refusesWindowWrites(hostId) ||
    isFrozenOrcadSourceSessionPartition(store, hostId) ||
    runtime.parts.layout.remoteServerLayouts.isRuntimePartitionFrozen(hostId) ||
    (isWslMoveWindowWriteHeld() && !isWslMoveUnsavedTextSaved())
  )
}

export { recordSessionWriteTrace, type SessionWriteTraceOp }

// Window saves cannot shrink main-owned membership; closes must commit explicitly from the owning window.
export function registerSessionCloseTerminalSurfaceHandler(
  runtime: OrcaRuntimeService,
  ipc: IpcHandleRegistrar,
  resolveSender: SessionSenderResolver = defaultMainSessionSender
): void {
  ipc.handle(
    'session:close-terminal-surface',
    (event, args: { worktreeId?: unknown; target?: unknown; reason?: unknown } | undefined) => {
      const sender = resolveSender(event)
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
      return runtime.parts.tabClose.closeTerminalSurfaceFromRenderer({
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
  noteHydrated: (windowKey: string, session: WorkspaceSessionState) => void,
  ipc: IpcHandleRegistrar,
  resolveSender: SessionSenderResolver = defaultMainSessionSender
): void {
  const { remoteServerLayouts } = runtime.parts.layout
  const { partitions } = remoteServerLayouts
  let editorHolds: ReturnType<typeof createEditorHolds> | undefined
  const loadHolds = async () => {
    const { createEditorHolds } = await import('./editor-draft-holds')
    return (editorHolds ??= createEditorHolds(runtime, store.getProfileStorageDirectory()))
  }
  ipc.handle('session:begin-edit', async (event, environment: string | null, id: string) => {
    const sender = resolveSender(event)
    if (!sender) {
      throw new Error('forbidden')
    }
    return (await loadHolds()).acquire(sender.windowKey, environment, id)
  })
  ipc.handle('session:end-edit', async (event, ticket: string) => {
    const sender = resolveSender(event)
    if (!sender || !editorHolds) {
      return false
    }
    return editorHolds.release(sender.windowKey, ticket)
  })
  // Optional hostId preserves local-partition behavior for older renderers.
  ipc.handle(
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

      await readyChangedSourceSessions(store, partitions)

      if (refusesWindowWrites(hostId) || isHiddenRetainedSourceSessionHostId(store, hostId)) {
        return getDefaultWorkspaceSession()
      }
      const stored = store.getWorkspaceSession(hostId)
      const lastSeen = partitions.readLastSeenSession(hostId, stored)
      const session =
        lastSeen ?? withoutMovedSourceRows(store, hostId, stored, runtime.windowOwnership)
      const senderWindowKey = resolveSender(event)?.windowKey ?? null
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
        const environmentId = runtimeEnvIdOf(hostId)
        if (environmentId) {
          partitions.overlay.moved.noteWindowRead(environmentId, senderWindowKey, stored)
        }
        runtime.windowOwnership.runtimeRehydration?.markPartitionHydrated(senderWindowKey, hostId)
      }
      return projected
    }
  )

  // Repo catalogs omit folder-only SSH hosts; enumerate session partitions directly (#12723).
  ipc.handle('session:list-host-ids', async () => {
    await readyChangedSourceSessions(store, partitions)

    const hostIds = store.getWorkspaceSessionHostIds()
    const lastSeenHostIds = partitions.listLastSeenHostIds()
    const combined =
      lastSeenHostIds.length > 0 ? [...new Set([...hostIds, ...lastSeenHostIds])] : hostIds
    return visibleSessionHostIds(store, combined)
  })
  ipc.handle(
    'session:set-pure-client-frozen',
    async (event, environmentId: string, frozen: boolean): Promise<boolean> => {
      if (typeof environmentId !== 'string' || !environmentId) {
        return false
      }
      const sender = resolveSender(event)
      if (!sender) {
        return false
      }
      await partitions.ready()
      const hostId = toRuntimeExecutionHostId(environmentId)
      if (frozen && store.getProfileStorageDirectory?.()) {
        await loadHolds()
      }
      return remoteServerLayouts.setHandoverSettled(
        environmentId,
        Boolean(frozen),
        store.getWorkspaceSession(hostId),
        sender.windowKey
      )
    }
  )
  ipc.handle('session:list-pure-client-frozen', async () => {
    await partitions.ready()
    return partitions.listFrozenEnvironmentIds()
  })
  ipc.handle(
    'session:list-unsaved-server-files',
    async (_event, environmentId: string): Promise<string[]> =>
      partitions.overlay.listUnsavedFiles(environmentId)
  )
  ipc.handle(
    'session:save-pure-client-desktop-overlay',
    async (event, environmentId: string, patch: PureClientDesktopOverlayPatch) => {
      if (
        typeof environmentId === 'string' &&
        environmentId &&
        patch &&
        typeof patch === 'object'
      ) {
        const sender = resolveSender(event)
        if (!sender) {
          return
        }
        await partitions.ready()
        applyRemoteDesktopOverlayPatch(remoteServerLayouts, environmentId, sender.windowKey, patch)
      }
    }
  )
  ipc.handle('session:forget-recovered-texts', (event, args: unknown) => {
    const texts = reopenedTextsSchema.parse(args)
    if (!resolveSender(event)) {
      return texts.map(() => false)
    }
    const savedPartitions = store.getAllWorkspaceSessionPartitionIds().map((hostId) => ({
      hostId,
      session: store.getWorkspaceSession(hostId),
      isFenced: isSessionPartitionFenced(store, runtime, hostId)
    }))
    const forgettable = forgettableWaitingTexts(savedPartitions, texts)
    const forgotten = texts.filter((_, index) => forgettable[index])
    for (const { hostId, isFenced } of savedPartitions) {
      if (!isFenced) {
        store.parts.sessionSnapshots.retireRecoveredTexts(forgotten, hostId)
      }
    }
    return forgettable
  })
  // Lifecycle success requires durable writes; Store.flush only logs failures.
  ipc.handle('session:flush', async (_event, options?: { unsavedTexts?: boolean }) => {
    if (options?.unsavedTexts) {
      await partitions.ready()
      partitions.overlay.flushOrThrow()
    }
    await store.flushPendingOrThrowAsync({ trackedOnly: true })
  })
  ipc.handle(
    'session:confirm-rehydration',
    (event, hostId?: string | null, workspaceKeys?: readonly string[] | null) => {
      const senderWindowKey = resolveSender(event)?.windowKey ?? null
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
  ipc.handle('session:release-rehydration-barrier', (event, hostId?: string | null) => {
    const senderWindowKey = resolveSender(event)?.windowKey ?? null
    if (!senderWindowKey || !runtime.windowOwnership) {
      return
    }
    runtime.windowOwnership.runtimeRehydration?.releasePartition(
      senderWindowKey,
      hostId,
      'renderer-rehydration-failed'
    )
  })
  ipc.handle('session:read-terminal-scrollback', (_event, args: { ref?: unknown } | undefined) =>
    typeof args?.ref === 'string'
      ? store.parts.sessions.readTerminalScrollbackSnapshotAsync(args.ref)
      : null
  )
}
