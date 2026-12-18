import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { paneSessionPartition } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { persistFreshPaneBinding } from './fresh-pane-binding'
import { rollbackWorkspaceSessionAfterFailedAsyncWrite } from '../../../persistence/restoring-sessions/workspace-session-write-rollback'
import { freezePublishedWorkspaceSession } from '../../../persistence/restoring-sessions/published-workspace-session-freeze'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { Store } from '../../../persistence/loading-store/store'
import { retireTerminalSurfaceFromPersistence } from '../../../runtime/terminal/surface/mobile-session-terminal-persistence-retirement'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { IPtyProvider, PtySpawnOptions } from '../../../providers/pty/provider-contract'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import type { ReplacedPaneOwner } from './replaced-pane-owner'
import { spawnCommitBindingOrigin } from '../../../persistence/loading-store/terminal-bindings/pty-binding-span'
import { resolvePersistedStablePaneOwner } from './stable-owner-resolution'

export { resolvePersistedStablePaneOwner, resolveStablePaneOwner } from './stable-owner-resolution'

export type StablePaneOwner = {
  handle?: string
  tabId: string
  leafId: string
  ptyId: string
  incarnationId?: string
  hasPersistedBinding?: true
  persistedIncarnationId?: string
  runtimeIncarnationId?: string
}
export type StablePaneAdoption = {
  result: PtySpawnResult
  owner: StablePaneOwner
  materialized?: true
} | null
export const stablePaneAdoptionsByOwnerKey = new Map<string, Promise<StablePaneAdoption>>()

export async function retirePersistedStablePaneOwner(
  store: Store | undefined,
  owner: StablePaneOwner,
  worktreeId: string,
  connectionId: string | null | undefined
): Promise<boolean> {
  if (!store) {
    return false
  }
  return store.runDurableMutation(() => {
    const paneKey = makePaneKey(owner.tabId, owner.leafId)
    const hostId = paneSessionPartition(worktreeId, connectionId) ?? LOCAL_EXECUTION_HOST_ID
    const current = resolvePersistedStablePaneOwner(store, paneKey, worktreeId, connectionId)
    if (!current) {
      // A renderer removal may still be waiting for its debounced write.
      return { value: true, persist: 'if-dirty', writtenHostIds: [] }
    }
    if (current.ptyId !== owner.ptyId || current.incarnationId !== owner.persistedIncarnationId) {
      return { value: false, persist: false, writtenHostIds: [] }
    }
    const session = store.getWorkspaceSession(hostId)
    const retired = retireTerminalSurfaceFromPersistence(session, {
      worktreeId,
      parentTabId: owner.tabId,
      leafId: owner.leafId,
      ptyId: owner.ptyId,
      ...(current.incarnationId ? { incarnationId: current.incarnationId } : {})
    })
    if (retired === session) {
      return { value: false, persist: false, writtenHostIds: [] }
    }
    store.setWorkspaceSession(retired, hostId, { workspaces: new Set([worktreeId]) })
    // The setter may normalize, so roll back from what it published.
    const staged = store.getWorkspaceSession(hostId)
    freezePublishedWorkspaceSession(staged)
    return {
      value: true,
      writtenHostIds: [hostId],
      writtenWorkspaces: new Map([[hostId, new Set([worktreeId])]]),
      rollback: () => {
        const current = store.getWorkspaceSession(hostId)
        const rolledBack = rollbackWorkspaceSessionAfterFailedAsyncWrite(session, staged, current)
        if (rolledBack !== current) {
          store.setWorkspaceSession(rolledBack, hostId)
        }
      }
    }
  })
}

export type StablePaneSpawnContext = {
  runtime: OrcaRuntimeService | undefined
  store?: Store
  provider: IPtyProvider
  spawnOptions: PtySpawnOptions
  owner: StablePaneOwner | null
  worktreeId?: string
  connectionId?: string | null
  resolveOwner?: () => StablePaneOwner | null
  onFreshSpawn?: (result: PtySpawnResult) => void
  /** Called before attaching an owner that took the pane during the first attach. */
  onOwnerReresolved?: (owner: StablePaneOwner) => void
  /** Only a spawn holding the pane's reservation: it binds next, so its bind swaps the dead id. */
  keepAbsentBinding?: (dead: ReplacedPaneOwner) => void
  /** Layout-owner build: a window's view, which attaches or starts nothing (attach-only-view.ts). */
  attachOnlyView?: true
}

export function stablePanePersistenceFence(
  owner: StablePaneOwner | null
): { ptyId: string; incarnationId?: string } | undefined {
  return owner?.hasPersistedBinding
    ? {
        ptyId: owner.ptyId,
        ...(owner.persistedIncarnationId ? { incarnationId: owner.persistedIncarnationId } : {})
      }
    : undefined
}

export async function persistAdmittedStablePaneBinding(args: {
  store: Store | undefined
  owner: StablePaneOwner | null
  result: PtySpawnResult
  worktreeId: string | undefined
  startupCwd: string | undefined
  correctStartupCwd?: string
  connectionId?: string | null
}): Promise<boolean> {
  const expectedBinding = stablePanePersistenceFence(args.owner)
  if (!args.store || !args.owner || !args.worktreeId) {
    return false
  }
  const binding = {
    worktreeId: args.worktreeId,
    tabId: args.owner.tabId,
    leafId: args.owner.leafId,
    ptyId: args.result.id,
    ...(args.result.incarnationId ? { incarnationId: args.result.incarnationId } : {}),
    ...(args.startupCwd ? { startupCwd: args.startupCwd } : {}),
    ...(args.correctStartupCwd ? { correctStartupCwd: args.correctStartupCwd } : {}),
    expectedBinding,
    mayCreate: false,
    mayReviveRetiredSurface: false,
    origin: spawnCommitBindingOrigin(args.result)
  }
  const persisted = expectedBinding
    ? await args.store.persistPtyBinding(
        binding,
        paneSessionPartition(binding.worktreeId, args.connectionId)
      )
    : await persistFreshPaneBinding(args.store, binding, args.connectionId)
  if (persisted === false) {
    throw new Error('terminal_pane_owner_changed')
  }
  return true
}
