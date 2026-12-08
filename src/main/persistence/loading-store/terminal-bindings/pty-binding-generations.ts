// In-memory generations advance on bind, retirement or rollback, including same-ID respawns; moves/removals do not.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { StoreRuntimeState } from '../store-runtime-state'

type GenerationRuntime = Pick<StoreRuntimeState, 'ptyBindingGenerations'>

const generationKey = (hostId: WorkspaceSessionPartitionId, leafId: string) =>
  `${hostId}\0${leafId}`
const generationVersions = new WeakMap<Map<string, number>, number>()
const generationsByHost = new WeakMap<
  Map<string, number>,
  Map<WorkspaceSessionPartitionId, Map<string, number>>
>()

export function bumpPtyBindingGeneration(
  runtime: GenerationRuntime,
  hostId: WorkspaceSessionPartitionId,
  leafId: string
): void {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return
  }
  const key = generationKey(hostId, leafId)
  setPtyBindingGeneration(
    runtime,
    hostId,
    leafId,
    (runtime.ptyBindingGenerations.get(key) ?? 0) + 1
  )
}

export function setPtyBindingGeneration(
  runtime: GenerationRuntime,
  hostId: WorkspaceSessionPartitionId,
  leafId: string,
  next: number
): void {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return
  }
  const key = generationKey(hostId, leafId)
  runtime.ptyBindingGenerations.set(key, next)
  let byHost = generationsByHost.get(runtime.ptyBindingGenerations)
  if (!byHost) {
    byHost = new Map()
    generationsByHost.set(runtime.ptyBindingGenerations, byHost)
  }
  let hostMap = byHost.get(hostId)
  if (!hostMap) {
    hostMap = new Map()
    byHost.set(hostId, hostMap)
  }
  hostMap.set(leafId, next)
  generationVersions.set(
    runtime.ptyBindingGenerations,
    (generationVersions.get(runtime.ptyBindingGenerations) ?? 0) + 1
  )
}

/** Undefined until this process writes the pane binding. */
export function ptyBindingGenerationOf(
  runtime: GenerationRuntime,
  hostId: WorkspaceSessionPartitionId,
  leafId: string
): number | undefined {
  return runtime.ptyBindingGenerations.get(generationKey(hostId, leafId))
}

/** Per-host map of bumped leafId → generation; undefined when no leaf on `hostId` has been bumped. */
export function ptyBindingGenerationsForHost(
  runtime: GenerationRuntime,
  hostId: WorkspaceSessionPartitionId
): ReadonlyMap<string, number> | undefined {
  return generationsByHost.get(runtime.ptyBindingGenerations)?.get(hostId)
}

/** Monotonic version advancing on every bumpPtyBindingGeneration call; 0 until the first bump. */
export function ptyBindingGenerationVersion(runtime: GenerationRuntime): number {
  return generationVersions.get(runtime.ptyBindingGenerations) ?? 0
}
