import {
  collectReachableModules,
  normalizeModulePath,
  PACKED_BACKEND_LAZY_CHUNK_PREFIX,
  type MainChunkModule
} from './main-chunk-entry-groups'

const AGENTS_CHUNK = `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}agents`

export const PROVIDER_ADAPTER_LAZY_GROUPS = [
  {
    chunk: `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}agent-codex`,
    rootSuffixes: ['/src/main/runtime/agent-session/installation/codex-runtime-adapter-factory.ts']
  },
  {
    chunk: `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}agent-claude`,
    rootSuffixes: ['/src/main/runtime/agent-session/installation/claude-runtime-adapter-factory.ts']
  },
  {
    chunk: `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}agent-acp`,
    rootSuffixes: ['/src/main/runtime/agent-session/installation/acp-runtime-adapter-factory.ts']
  },
  {
    chunk: `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}agent-alt`,
    rootSuffixes: [
      '/src/main/pi/rpc-runtime-registration.ts',
      '/src/main/runtime/agent-session/installation/muse-msp-runtime-registration.ts',
      '/src/main/runtime/agent-session/installation/zcode-runtime-registration.ts'
    ]
  }
] as const

export const PROVIDER_ADAPTER_LAZY_CHUNKS: readonly string[] = PROVIDER_ADAPTER_LAZY_GROUPS.map(
  (group) => group.chunk
)

/**
 * Splits provider-exclusive adapter modules out of `packed-backend-lazy-agents` into per-provider
 * lazy chunks. Any module shared across providers, statically imported from outside the factories,
 * or dynamically imported from outside (e.g. model-catalog prewarm probes) stays in `agents`.
 */
export function partitionLazyProviderAdapterChunks(
  allModuleIds: readonly string[],
  getModuleInfo: (id: string) => MainChunkModule | null,
  chunkNameByModuleId: Map<string, string>
): void {
  const findBySuffix = (suffix: string): string | undefined =>
    allModuleIds.find((id) => normalizeModulePath(id).endsWith(suffix))

  const ownedByGroup: { chunk: string; ids: Set<string> }[] = []
  const ownerCount = new Map<string, number>()
  const factoryRootIds = new Set<string>()

  for (const group of PROVIDER_ADAPTER_LAZY_GROUPS) {
    const roots = group.rootSuffixes
      .map(findBySuffix)
      .filter((id): id is string => typeof id === 'string')
    for (const root of roots) {
      factoryRootIds.add(root)
    }
    const closure = collectReachableModules(roots, getModuleInfo, false)
    const ids = new Set<string>()
    for (const id of closure) {
      if (chunkNameByModuleId.get(id) === AGENTS_CHUNK) {
        ids.add(id)
        ownerCount.set(id, (ownerCount.get(id) ?? 0) + 1)
      }
    }
    ownedByGroup.push({ chunk: group.chunk, ids })
  }

  const outsideDynamicTargets = new Set<string>()
  for (const id of allModuleIds) {
    if (ownerCount.has(id)) {
      continue
    }
    for (const target of getModuleInfo(id)?.dynamicallyImportedIds ?? []) {
      outsideDynamicTargets.add(target)
    }
  }

  const sharedSeeds: string[] = []
  for (const [id, count] of ownerCount) {
    if (count > 1 || (!factoryRootIds.has(id) && outsideDynamicTargets.has(id))) {
      sharedSeeds.push(id)
      continue
    }
    const info = getModuleInfo(id)
    const hasOutsideStaticImporter = info?.importers.some(
      (importer) =>
        !ownerCount.has(importer) && (getModuleInfo(importer)?.importedIds.includes(id) ?? false)
    )
    if (hasOutsideStaticImporter) {
      sharedSeeds.push(id)
    }
  }

  const mustStay = collectReachableModules(sharedSeeds, getModuleInfo, false)
  for (const { chunk, ids } of ownedByGroup) {
    for (const id of ids) {
      if (!mustStay.has(id)) {
        chunkNameByModuleId.set(id, chunk)
      }
    }
  }
}
