import {
  PoolCapacityError,
  type HostPoolRecipePort
} from '../../../runtime/orchestration/hosts/pools/host-pool-recipe-port'

/**
 * The pool recipe port, loading the recipe runner only when a pool first needs it. The host passes
 * how it retires a re-pointed server's transport (the desktop also closes its browser hosts).
 */
export function lazyHostPoolRecipes(
  invalidateTransport: (environmentId: string) => unknown
): HostPoolRecipePort {
  let loaded: Promise<HostPoolRecipePort> | null = null
  const port = () => {
    loaded ??= import('./host-pool-recipes').then(({ createHostPoolRecipes }) =>
      createHostPoolRecipes(invalidateTransport)
    )
    return loaded
  }
  return {
    create: async (...args) => (await port()).create(...args),
    resume: async (...args) => (await port()).resume(...args),
    suspend: async (...args) => (await port()).suspend(...args),
    destroy: async (...args) => (await port()).destroy(...args),
    capacity: async (...args) => (await port()).capacity(...args),
    recipeFingerprint: async (...args) => (await port()).recipeFingerprint(...args),
    isCapacityError: (error) => error instanceof PoolCapacityError
  }
}
