import type { LeaseSourceRuntime } from '../host-lease-states'
import type { HostPool } from '#shared/orchestration/hosts/host-pool-contract'
import type { OrcaRuntimeService } from '../../../orca-runtime'

/** What pool steps need of the runtime: its DB and its paired servers. */
export type PoolRuntime = {
  parts: {
    orchestration: Pick<
      OrcaRuntimeService['parts']['orchestration'],
      'getOrchestrationDb' | 'resolveOrchestrationWorkerServer'
    >
  }
} & LeaseSourceRuntime

/** The recipe has no room now (its create or resume exited 75); not a failure of the member. */
export class PoolCapacityError extends Error {}

/** A member's paired server and the recipe's own record of it (opaque here). */
export type PoolMemberMade = { environmentId: string; recipeResult: unknown }

/**
 * What pools need from the host side: running the pool's recipe and pairing or re-pointing the
 * server it makes. The desktop and headless hosts install it; a runtime without it has no pools.
 */
export type HostPoolRecipePort = {
  create(pool: HostPool, instanceId: string): Promise<PoolMemberMade>
  /** Returns the recipe result to keep; the member keeps its environment and pairing. */
  resume(
    pool: HostPool,
    instanceId: string,
    environmentId: string,
    recipeResult: unknown
  ): Promise<unknown>
  suspend(pool: HostPool, instanceId: string, recipeResult: unknown): Promise<void>
  destroy(
    pool: HostPool,
    instanceId: string,
    environmentId: string | null,
    recipeResult: unknown
  ): Promise<void>
  /** What the pool's recipe capacity step printed (the room left for members); null when the
   *  recipe has none. Throws when the step fails. */
  capacity(pool: HostPool): Promise<string | null>
  /** A digest of the pool's recipe as its checkout declares it now. */
  recipeFingerprint(pool: Pick<HostPool, 'name' | 'repoPath' | 'recipeId'>): Promise<string>
  /** Whether a failure is the recipe's "no capacity" answer. */
  isCapacityError(error: unknown): boolean
}

let installed: HostPoolRecipePort | null = null

/** Installed once by the host process at startup. */
export function installHostPoolRecipes(port: HostPoolRecipePort | null): void {
  installed = port
}

export function hostPoolRecipes(): HostPoolRecipePort | null {
  return installed
}
