import type { AgentModelCatalogProbe } from '../../../native-chat/agent-model-catalog/agent-model-catalog-discovery'

type ProbeResolver = NonNullable<AgentModelCatalogProbe['resolve']>
type LegacyProbeResolver = NonNullable<AgentModelCatalogProbe['resolveLegacy']>

/** Builds the real probe on first use so its provider code stays off the eager main bundle. */
export function lazyModelCatalogProbe(
  load: () => Promise<AgentModelCatalogProbe>,
  { legacy }: { legacy: boolean }
): AgentModelCatalogProbe {
  let pending: Promise<AgentModelCatalogProbe> | undefined
  const probe = (): Promise<AgentModelCatalogProbe> => {
    // A failed chunk load retries on the next call instead of pinning the rejection.
    pending ??= load().catch((error: unknown) => {
      pending = undefined
      throw error
    })
    return pending
  }
  const resolve: ProbeResolver = async (...args) => {
    const loaded = await probe()
    if (!loaded.resolve) {
      throw new Error('Model catalog probe has no resolver')
    }
    return loaded.resolve(...args)
  }
  const resolveLegacy: LegacyProbeResolver = async (...args) => {
    const loaded = await probe()
    if (!loaded.resolveLegacy) {
      throw new Error('Model catalog probe has no legacy resolver')
    }
    return loaded.resolveLegacy(...args)
  }
  const run: AgentModelCatalogProbe = async (home, options) => (await probe())(home, options)
  return Object.assign(run, legacy ? { resolve, resolveLegacy } : { resolve })
}
