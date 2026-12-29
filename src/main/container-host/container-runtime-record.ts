import type { EphemeralVmRuntimeRecord } from '#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'

/** Marks the record that ties a container to its workspace. Its id is the name of the container. */
export const CONTAINER_RECIPE_ID = 'orca-container'

export function isContainerRuntime(runtime: Pick<EphemeralVmRuntimeRecord, 'recipeId'>): boolean {
  return runtime.recipeId === CONTAINER_RECIPE_ID
}
