// In-memory generations advance on bind, retirement or rollback, including same-ID respawns; moves/removals do not.

import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { StoreRuntimeState } from '../store-runtime-state'

type GenerationRuntime = Pick<StoreRuntimeState, 'ptyBindingGenerations'>

const generationKey = (hostId: ExecutionHostId, leafId: string) => `${hostId}\0${leafId}`
const generationVersions = new WeakMap<Map<string, number>, number>()

export function bumpPtyBindingGeneration(
  runtime: GenerationRuntime,
  hostId: ExecutionHostId,
  leafId: string
): void {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return
  }
  const key = generationKey(hostId, leafId)
  runtime.ptyBindingGenerations.set(key, (runtime.ptyBindingGenerations.get(key) ?? 0) + 1)
  generationVersions.set(
    runtime.ptyBindingGenerations,
    (generationVersions.get(runtime.ptyBindingGenerations) ?? 0) + 1
  )
}

/** Undefined until this process writes the pane binding. */
export function ptyBindingGenerationOf(
  runtime: GenerationRuntime,
  hostId: ExecutionHostId,
  leafId: string
): number | undefined {
  return runtime.ptyBindingGenerations.get(generationKey(hostId, leafId))
}

/** Monotonic version advancing on every bumpPtyBindingGeneration call; 0 until the first bump. */
export function ptyBindingGenerationVersion(runtime: GenerationRuntime): number {
  return generationVersions.get(runtime.ptyBindingGenerations) ?? 0
}
