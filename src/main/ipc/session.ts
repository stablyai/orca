import type { ReconnectFactsFor } from '../persistence/window-save-view'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { runtimeEnvIdOf } from '../runtime/workspace-layout/remote-server-overlay-drafts'
import { registerBrowserHistoryEdits } from './browser-history-edits'
import { createWindowSessionFencer } from '../runtime/window-ownership/window-view/window-view-session-fencer'
import { runWithDraftWriteWindow } from '../runtime/terminal/surface/window-layout-editor-drafts'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '#shared/execution-host/execution-host'
import { advanceSavedPartitionForViewWrite } from '../runtime/terminal/surface/saved-partition-layout-cache'
import { windowViewPatchForMain, windowViewSaveForMain } from '../persistence/window-save-view'
import { windowWrittenWorkspaces } from '../persistence/window-session-written-workspaces'
import {
  parseWindowViewRecord,
  type WindowViewRecord
} from '#shared/workspace-layout/persistence/window-view-record'
import {
  defaultMainSessionSender,
  isSessionPartitionFenced,
  recordSessionWriteTrace,
  registerSessionCloseTerminalSurfaceHandler,
  registerSessionReadAndFlushHandlers,
  type SessionSenderResolver
} from './session-write-trace'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import type { WorkspaceSessionSetResult } from '#shared/workspace-session/workspace-session-set'
import { isNoopWindowSessionPatch } from '../persistence/window-session-patch-noop'
import { noteWindowSessionSaveUnchangedIfLoaded } from '../browser/extensions/browser-extension-runtime-hooks'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '#shared/workspace-session/workspace-session-state-types'
import {
  applyWorkspaceSessionEntriesPatch,
  storedDifferently,
  type WorkspaceSessionEntriesPatch,
  type WorkspaceSessionEntriesPatchResult
} from '#shared/workspace-session/workspace-session-entries-patch'
import {
  checkpointHistoryFilters,
  windowSessionWrite,
  withoutTeammateWindowView
} from '../persistence/window-session-write'
import { isWslMoveUnsavedTextSaved } from '../persistence/moving-wsl-projects/quiescence/wsl-move-window-write-hold'
import { openFilesWithUnsavedText } from '../persistence/moving-wsl-projects/terminal-state/wsl-move-unsaved-text'

/** What a window may still save while a move holds its other state. */
function unsavedTextOnly(
  stored: WorkspaceSessionState,
  save: WorkspaceSessionPatch
): WorkspaceSessionPatch {
  return save.openFilesByWorktree
    ? {
        openFilesByWorktree: openFilesWithUnsavedText(
          stored.openFilesByWorktree,
          save.openFilesByWorktree
        )
      }
    : {}
}

export function registerSessionHandlers(
  store: Store,
  runtime: OrcaRuntimeService,
  ipc: IpcHandleRegistrar,
  resolveSender: SessionSenderResolver = defaultMainSessionSender,
  reportPatchStatus = false
): void {
  // Why: renderer saves would change a fenced host's frozen source partition, or write back what a
  // WSL move rewrote under this window before main reloads it.
  const isFenced = (hostId?: string | null): boolean =>
    isSessionPartitionFenced(store, runtime, hostId)

  const noteSaved = (
    hostId: string | null | undefined,
    windowKey: string,
    save: WorkspaceSessionPatch
  ): void => {
    const environmentId = runtimeEnvIdOf(hostId)
    if (environmentId) {
      void runtime.parts.layout.remoteServerLayouts.partitions.overlay.noteSavedSession(
        environmentId,
        windowKey,
        save.openFilesByWorktree !== undefined
      )
    }
  }

  const { windowOwnership } = runtime.parts.window
  const fencer = createWindowSessionFencer(windowOwnership, store)
  const historyEdits = registerBrowserHistoryEdits(
    store,
    ipc,
    resolveSender,
    isFenced,
    (windowKey, rows) => void patchWindowSession(windowKey, () => rows, null)
  )
  checkpointHistoryFilters.set(store, (state, windowKey) =>
    historyEdits.withoutRemoved(state, windowKey, true)
  )
  // Once main is the only window, its saves replace the history instead of merging into it.
  let wasMerging = windowOwnership?.hasSecondaryClaims() ?? false
  windowOwnership?.onStateChanged?.(() => {
    const isMerging = windowOwnership.hasSecondaryClaims()
    if (wasMerging && !isMerging) {
      historyEdits.shareSaved()
    }
    wasMerging = isMerging
  })
  registerSessionReadAndFlushHandlers(
    store,
    runtime,
    fencer.noteHydrated,
    ipc,
    historyEdits.readSender,
    historyEdits.noteLocalHydrated
  )

  const reconnectFactsFor: ReconnectFactsFor = (session, partition) =>
    runtime.parts.resume.shutdownReconnectFactsFor(session, partition)
  const sessionForMain = (
    args: WorkspaceSessionState,
    hostId: string | null | undefined,
    view: WindowViewRecord | undefined
  ) =>
    windowViewSaveForMain(
      store.getWorkspaceSession(hostId),
      args,
      hostId,
      view,
      reconnectFactsFor,
      store
    )
  const patchForMain = (
    args: WorkspaceSessionPatch,
    hostId: string | null | undefined,
    entries: WorkspaceSessionEntriesPatch | undefined,
    view: WindowViewRecord | undefined
  ) => {
    const stored = store.getWorkspaceSession(hostId)
    const { patch, touched, unkept, partitionAdvance } = windowViewPatchForMain(
      stored,
      args,
      hostId,
      view,
      reconnectFactsFor,
      store,
      entries
    )
    return {
      save: patch,
      written: touched ? windowWrittenWorkspaces(stored, patch, touched, entries) : undefined,
      unkept,
      partitionAdvance
    }
  }

  ipc.handle(
    'session:set',
    (
      event,
      args: WorkspaceSessionState,
      hostId?: string | null,
      options?: { view?: unknown }
    ): WorkspaceSessionSetResult => {
      const sender = resolveSender(event)
      const senderWindowKey = sender?.windowKey ?? null
      const stored = !senderWindowKey || isFenced(hostId) ? null : store.getWorkspaceSession(hostId)
      const kept = historyEdits.withoutRemoved(args, senderWindowKey)
      const own = stored && windowSessionWrite(hostId, kept, stored)
      if (!senderWindowKey || !stored || !own) {
        recordSessionWriteTrace({ op: 'set', hostId, outcome: 'skipped', sender })
        return { status: 'skipped' }
      }
      let rejectedForeign = false
      const save = fencer.fenceState(stored, own, hostId, senderWindowKey, () => {
        rejectedForeign = true
      })
      const fencedView = fencer.fenceView(
        stored,
        withoutTeammateWindowView(parseWindowViewRecord(options?.view)),
        hostId,
        senderWindowKey
      )
      const full = sessionForMain(save, hostId, fencedView)
      const next = isWslMoveUnsavedTextSaved()
        ? { ...stored, ...unsavedTextOnly(stored, full) }
        : full
      runWithDraftWriteWindow(senderWindowKey, () => {
        store.parts.sessionSnapshots.setWorkspaceSession(next, hostId)
      })
      noteSaved(hostId, senderWindowKey, own)
      recordSessionWriteTrace({
        op: 'set',
        hostId,
        outcome: 'applied',
        sender,
        rejectedForeign
      })
      return { status: 'applied' }
    }
  )

  const patchWindowSession = (
    senderWindowKey: string,
    toPatch: (stored: WorkspaceSessionState) => WorkspaceSessionPatch,
    hostId: string | null | undefined,
    entries?: WorkspaceSessionEntriesPatch,
    view?: WindowViewRecord
  ): Omit<WorkspaceSessionEntriesPatchResult, 'normalizedFields'> & {
    unkept?: Record<string, string[]>
  } => {
    const stored = isFenced(hostId) ? null : store.getWorkspaceSession(hostId)
    const own = stored && windowSessionWrite(hostId, toPatch(stored), stored, entries)
    if (!stored || !own) {
      return { status: 'skipped' }
    }
    const fencedView = fencer.fenceView(
      stored,
      withoutTeammateWindowView(view),
      hostId,
      senderWindowKey
    )
    const whole = patchForMain(own, hostId, entries, fencedView)
    const textOnly = isWslMoveUnsavedTextSaved()
    const save = textOnly ? unsavedTextOnly(stored, whole.save) : whole.save
    const { written, unkept } = whole
    const partitionAdvance = textOnly ? undefined : whole.partitionAdvance
    if (Object.keys(save).length === 0 || isNoopWindowSessionPatch(stored, save)) {
      noteWindowSessionSaveUnchangedIfLoaded(hostId)
      noteSaved(hostId, senderWindowKey, own)
      return { status: 'unchanged', ...(unkept ? { unkept } : {}) }
    }
    runWithDraftWriteWindow(senderWindowKey, () => {
      store.parts.sessionSnapshots.patchWorkspaceSession(save, hostId, written)
    })
    noteSaved(hostId, senderWindowKey, own)
    if (partitionAdvance) {
      advanceSavedPartitionForViewWrite({
        hostId: normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID,
        previousSession: stored,
        nextSession: store.getWorkspaceSession(hostId),
        owner: store,
        desktopViewMaps: partitionAdvance.desktopViewMaps,
        facts: partitionAdvance.facts,
        changedWorkspaces: partitionAdvance.changedWorkspaces
      })
    }
    return { status: 'applied', ...(unkept ? { unkept } : {}) }
  }

  // `view`: the window's view record of the workspaces main owns (main-owned layouts).
  ipc.handle(
    'session:patch',
    (event, args: WorkspaceSessionPatch, hostId?: string | null, view?: unknown) => {
      const sender = resolveSender(event)
      if (!sender || isFenced(hostId)) {
        recordSessionWriteTrace({ op: 'patch', hostId, outcome: 'skipped', sender })
        return
      }
      const stored = store.getWorkspaceSession(hostId)
      let rejectedForeign = false
      const kept = historyEdits.withoutRemoved(args, sender.windowKey)
      const fencedPatch = fencer.fencePatch(stored, kept, hostId, sender.windowKey, () => {
        rejectedForeign = true
      })
      const result = patchWindowSession(
        sender.windowKey,
        () => fencedPatch,
        hostId,
        undefined,
        parseWindowViewRecord(view)
      )
      recordSessionWriteTrace({
        op: 'patch',
        hostId,
        outcome: result.status,
        sender,
        rejectedForeign
      })
      return reportPatchStatus ? result.status : undefined
    }
  )

  // Changed keys only: rebuilt into whole fields from the stored partition, then saved as a patch.
  ipc.handle(
    'session:patch-entries',
    (
      event,
      args: WorkspaceSessionEntriesPatch,
      hostId?: string | null,
      view?: unknown
    ): WorkspaceSessionEntriesPatchResult => {
      const sender = resolveSender(event)
      if (!sender || isFenced(hostId)) {
        recordSessionWriteTrace({ op: 'patch-entries', hostId, outcome: 'skipped', sender })
        return { status: 'skipped' }
      }
      const storedBefore = store.getWorkspaceSession(hostId)
      let rejectedForeign = false
      const fencedArgs = fencer.fenceEntriesPatch(
        storedBefore,
        { ...args, fields: historyEdits.withoutRemoved(args.fields, sender.windowKey) },
        hostId,
        sender.windowKey,
        () => {
          rejectedForeign = true
        }
      )
      const { unkept, ...result } = patchWindowSession(
        sender.windowKey,
        (stored) => applyWorkspaceSessionEntriesPatch(stored, fencedArgs),
        hostId,
        fencedArgs,
        parseWindowViewRecord(view)
      )
      recordSessionWriteTrace({
        op: 'patch-entries',
        hostId,
        outcome: result.status,
        sender,
        rejectedForeign
      })
      if (result.status === 'skipped') {
        return result
      }
      // Normalization, fences and main's sleep records can store something else, saved or not.
      const differ = storedDifferently(store.getWorkspaceSession(hostId), fencedArgs)
      // View facts main did not keep go again too: their layout fields never reach the comparison above.
      const normalizedEntries: Record<string, string[]> = { ...differ.entries }
      for (const [field, keys] of Object.entries(unkept ?? {})) {
        normalizedEntries[field] = [...new Set([...(normalizedEntries[field] ?? []), ...keys])]
      }
      return {
        ...result,
        ...(differ.fields.length > 0 ? { normalizedFields: differ.fields } : {}),
        ...(Object.keys(normalizedEntries).length > 0 ? { normalizedEntries } : {})
      }
    }
  )

  registerSessionCloseTerminalSurfaceHandler(runtime, ipc, resolveSender)
}
