import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { createWindowSessionFencer } from '../runtime/window-ownership/window-view-session-fencer'
import { runWithDraftWriteWindow } from '../runtime/terminal/surface/window-layout-editor-drafts'
import { isFrozenOrcadSourceSessionPartition } from '../persistence/migrating-orcad-catalog/source/catalog/orcad-source-visibility'
import { isWslMoveWindowWriteHeld } from '../persistence/moving-wsl-projects/quiescence/wsl-move-window-write-hold'
import { windowViewPatchForMain, windowViewSaveForMain } from '../persistence/window-save-view'
import { windowWrittenWorkspaces } from '../persistence/window-session-written-workspaces'
import {
  parseWindowViewRecord,
  type WindowViewRecord
} from '../../shared/workspace-layout/persistence/window-view-record'
import { windowSaveKeepingMainSleepRecords } from '../persistence/window-save-sleep-records'
import {
  windowSaveKeepingRelayOwnership,
  type WindowSessionSetOptions
} from '../persistence/window-save-relay-ownership'
import {
  carriedRelayStatus,
  parseCarriedDesktopRelays,
  registerDesktopRelayHandlers
} from './session-desktop-relays'
import {
  recordSessionWriteTrace,
  registerSessionCloseTerminalSurfaceHandler,
  registerSessionReadAndFlushHandlers,
  resolveFullWindowSender
} from './session-write-trace'
import type { WorkspaceSessionSetResult } from '../../shared/workspace-session/desktop-relay-write'
import type { DesktopRelayHostWrite } from '../../shared/workspace-session/desktop-relay-ownership'
import { isNoopWindowSessionPatch } from '../persistence/window-session-patch-noop'
import { noteWindowSessionSaveUnchanged } from '../browser/extensions/tabs-and-windows/browser-extension-discarded-tabs'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../shared/workspace-layout/layout-owner-switch'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../shared/execution-host/execution-host'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../shared/workspace-session/workspace-session-state-types'
import {
  applyWorkspaceSessionEntriesPatch,
  storedDifferently,
  type WorkspaceSessionEntriesPatch,
  type WorkspaceSessionEntriesPatchResult
} from '../../shared/workspace-session/workspace-session-entries-patch'
import {
  refusesWindowWrites,
  windowSessionWrite,
  withoutTeammateWindowView
} from '../persistence/window-session-write'

export function registerSessionHandlers(store: Store, runtime: OrcaRuntimeService): void {
  // Why: renderer saves would change a fenced host's frozen source partition, or write back what a
  // WSL move rewrote under this window before main reloads it.
  const isFenced = (hostId?: string | null): boolean =>
    refusesWindowWrites(hostId) ||
    isFrozenOrcadSourceSessionPartition(store, hostId) ||
    isWslMoveWindowWriteHeld()

  const resolveFullWindowKey = (event: IpcMainInvokeEvent): string | null =>
    resolveFullWindowSender(event)?.windowKey ?? null
  const fencer = createWindowSessionFencer(runtime.windowOwnership, store)
  registerSessionReadAndFlushHandlers(store, runtime, fencer.noteHydrated)

  const reconnectFactsFor =
    typeof runtime.shutdownReconnectFactsFor === 'function'
      ? runtime.shutdownReconnectFactsFor.bind(runtime)
      : undefined
  // Main owns layout membership: it writes the window's view record into its own layout records.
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
  /** `entries`: the window's changed keys, when it sent only those. */
  const patchForMain = (
    args: WorkspaceSessionPatch,
    hostId: string | null | undefined,
    entries: WorkspaceSessionEntriesPatch | undefined,
    view: WindowViewRecord | undefined
  ) => {
    const stored = store.getWorkspaceSession(hostId)
    const { patch, touched, unkept } = windowViewPatchForMain(
      stored,
      args,
      hostId,
      view,
      reconnectFactsFor,
      store,
      entries
    )
    // Main merges layout fields itself, so the keys it wrote bound what the save changes.
    return {
      save: patch,
      written: touched ? windowWrittenWorkspaces(stored, patch, touched, entries) : undefined,
      unkept
    }
  }

  const relayApplier = registerDesktopRelayHandlers(store, isFenced, {
    resolveFullWindowKey,
    ownerOf: runtime.windowOwnership ? (ws) => runtime.windowOwnership.ownerOf(ws) : undefined,
    hasSecondaryClaims: runtime.windowOwnership
      ? () => runtime.windowOwnership.hasSecondaryClaims()
      : undefined
  })

  ipcMain.handle(
    'session:set',
    (
      event,
      args: WorkspaceSessionState,
      hostId?: string | null,
      options?: WindowSessionSetOptions
    ): WorkspaceSessionSetResult => {
      const sender = resolveFullWindowSender(event)
      const senderWindowKey = sender?.windowKey ?? null
      const stored = !senderWindowKey || isFenced(hostId) ? null : store.getWorkspaceSession(hostId)
      const own = stored && windowSessionWrite(hostId, args, stored)
      if (!senderWindowKey || !stored || !own) {
        recordSessionWriteTrace({ op: 'set', hostId, outcome: 'skipped', sender })
        return { status: 'skipped' }
      }
      let rejectedForeign = false
      const fencedArgs = fencer.fenceState(stored, own, hostId, senderWindowKey, () => {
        rejectedForeign = true
      })
      const save = windowSaveKeepingRelayOwnership(stored, fencedArgs, 'set', options)
      const fencedView = fencer.fenceView(
        stored,
        withoutTeammateWindowView(parseWindowViewRecord(options?.view)),
        hostId,
        senderWindowKey
      )
      const next = ORCA_LAYOUT_OWNER_IS_MAIN
        ? sessionForMain(save, hostId, fencedView)
        : windowSaveKeepingMainSleepRecords(stored, save, 'set')
      // Main-owned layout recomputes relay ids itself; the window never sends them separately there.
      const relays = ORCA_LAYOUT_OWNER_IS_MAIN
        ? null
        : parseCarriedDesktopRelays(options?.carried, hostId)
      const relayHostId = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
      const applied = relays ? relayApplier([relayHostId])(relayHostId, relays, next) : null
      // One publish for the snapshot and the relay ids that ride with it.
      runWithDraftWriteWindow(senderWindowKey, () => {
        store.setWorkspaceSession({ ...next, ...applied?.patch }, hostId)
      })
      applied?.stored()
      recordSessionWriteTrace({
        op: 'set',
        hostId,
        outcome: 'applied',
        sender,
        rejectedForeign
      })
      const status = carriedRelayStatus(applied)
      return status ? { status: 'applied', relays: status } : { status: 'applied' }
    }
  )

  /** `relays`: the window's relay ids for this partition, applied by ownership in the same publish. */
  const patchWindowSession = (
    senderWindowKey: string,
    toPatch: (stored: WorkspaceSessionState) => WorkspaceSessionPatch,
    hostId: string | null | undefined,
    entries?: WorkspaceSessionEntriesPatch,
    relays?: DesktopRelayHostWrite | null,
    view?: WindowViewRecord
  ): Omit<WorkspaceSessionEntriesPatchResult, 'normalizedFields'> & {
    unkept?: Record<string, string[]>
  } => {
    const stored = isFenced(hostId) ? null : store.getWorkspaceSession(hostId)
    const own = stored && windowSessionWrite(hostId, toPatch(stored), stored)
    if (!stored || !own) {
      return { status: 'skipped' }
    }
    const fencedView = fencer.fenceView(
      stored,
      withoutTeammateWindowView(view),
      hostId,
      senderWindowKey
    )
    const args = windowSaveKeepingRelayOwnership(stored, own, 'patch')
    const { save, written, unkept } = ORCA_LAYOUT_OWNER_IS_MAIN
      ? patchForMain(args, hostId, entries, fencedView)
      : {
          save: windowSaveKeepingMainSleepRecords(stored, args, 'patch'),
          written: undefined,
          unkept: undefined
        }
    // Main-owned layout recomputes relay ids itself; the window never sends them separately there.
    const relayHostId = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
    const applied =
      relays && !ORCA_LAYOUT_OWNER_IS_MAIN
        ? relayApplier([relayHostId])(relayHostId, relays, { ...stored, ...save })
        : null
    const relayStatus = carriedRelayStatus(applied)
    const withRelays = relayStatus ? { relays: relayStatus } : {}
    if (
      ORCA_LAYOUT_OWNER_IS_MAIN
        ? Object.keys(save).length === 0 || isNoopWindowSessionPatch(stored, save)
        : isNoopWindowSessionPatch(stored, save)
    ) {
      if (applied?.patch) {
        store.patchWorkspaceSessionRelays(applied.patch, hostId, applied.changedTabIds)
        applied.stored()
        return { status: 'applied', ...withRelays }
      }
      noteWindowSessionSaveUnchanged(hostId)
      return { status: 'unchanged', ...withRelays, ...(unkept ? { unkept } : {}) }
    }
    // One publish for the entries and the relay ids that ride with them.
    runWithDraftWriteWindow(senderWindowKey, () => {
      store.patchWorkspaceSession({ ...save, ...applied?.patch }, hostId, written)
    })
    applied?.stored()
    return { status: 'applied', ...withRelays, ...(unkept ? { unkept } : {}) }
  }

  // `view`: the window's view record of the workspaces main owns (main-owned layouts).
  ipcMain.handle(
    'session:patch',
    (event, args: WorkspaceSessionPatch, hostId?: string | null, view?: unknown) => {
      const sender = resolveFullWindowSender(event)
      if (!sender) {
        recordSessionWriteTrace({ op: 'patch', hostId, outcome: 'skipped', sender })
        return
      }
      const stored = store.getWorkspaceSession(hostId)
      let rejectedForeign = false
      const fencedPatch = fencer.fencePatch(stored, args, hostId, sender.windowKey, () => {
        rejectedForeign = true
      })
      const result = patchWindowSession(
        sender.windowKey,
        () => fencedPatch,
        hostId,
        undefined,
        null,
        parseWindowViewRecord(view)
      )
      recordSessionWriteTrace({
        op: 'patch',
        hostId,
        outcome: result.status,
        sender,
        rejectedForeign
      })
    }
  )

  // Changed keys only: rebuilt into whole fields from the stored partition, then saved as a patch.
  ipcMain.handle(
    'session:patch-entries',
    (
      event,
      args: WorkspaceSessionEntriesPatch,
      hostId?: string | null,
      relays?: unknown,
      view?: unknown
    ): WorkspaceSessionEntriesPatchResult => {
      const sender = resolveFullWindowSender(event)
      if (!sender) {
        recordSessionWriteTrace({ op: 'patch-entries', hostId, outcome: 'skipped', sender })
        return { status: 'skipped' }
      }
      const storedBefore = store.getWorkspaceSession(hostId)
      let rejectedForeign = false
      const fencedArgs = fencer.fenceEntriesPatch(
        storedBefore,
        args,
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
        parseCarriedDesktopRelays(relays, hostId),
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

  registerSessionCloseTerminalSurfaceHandler(runtime)
}
