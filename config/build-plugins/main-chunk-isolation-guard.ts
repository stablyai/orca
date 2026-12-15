import type { Rollup } from 'vite'
import {
  MAIN_LAZY_DOMAIN_RULES,
  PACKED_BACKEND_LAZY_CHUNK_PREFIX,
  PACKED_BACKEND_LAZY_DOMAIN_CHUNKS,
  PACKED_LAZY_CHUNK_PREFIX
} from './main-chunk-entry-groups'

type OutputChunk = Rollup.OutputChunk

export function collectChunkClosure(
  entry: OutputChunk,
  byFileName: Map<string, OutputChunk>,
  includeDynamic: boolean
): OutputChunk[] {
  const seen = new Set<string>()
  const result: OutputChunk[] = []
  const stack = [entry.fileName]
  while (stack.length > 0) {
    const fileName = stack.pop()!
    if (seen.has(fileName)) {
      continue
    }
    seen.add(fileName)
    const chunk = byFileName.get(fileName)
    if (!chunk) {
      continue
    }
    result.push(chunk)
    const next = includeDynamic ? [...chunk.imports, ...chunk.dynamicImports] : chunk.imports
    for (const dep of next) {
      if (!seen.has(dep)) {
        stack.push(dep)
      }
    }
  }
  return result
}

const PLUGIN_EXCLUDED_CHUNK_NAMES = new Set([
  'main-startup',
  `${PACKED_LAZY_CHUNK_PREFIX}backend-ready`,
  `${PACKED_LAZY_CHUNK_PREFIX}boot`,
  `${PACKED_LAZY_CHUNK_PREFIX}deferred`,
  `${PACKED_LAZY_CHUNK_PREFIX}misc`,
  `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}misc`,
  'packed-backend-runtime'
])

const PLUGIN_CHUNK_NAMES = new Set([
  `${PACKED_LAZY_CHUNK_PREFIX}plugin-startup`,
  'packed-backend-plugin-startup',
  `${PACKED_LAZY_CHUNK_PREFIX}plugins`,
  'packed-backend-lazy-plugins'
])

const PLUGIN_STARTUP_CHUNK_NAMES = new Set([
  `${PACKED_LAZY_CHUNK_PREFIX}plugin-startup`,
  'packed-backend-plugin-startup'
])

const PLUGIN_STARTUP_FORBIDDEN_CHUNKS = new Set([
  ...MAIN_LAZY_DOMAIN_RULES.map((rule) => rule.chunk),
  `${PACKED_LAZY_CHUNK_PREFIX}misc`,
  ...PACKED_BACKEND_LAZY_DOMAIN_CHUNKS,
  `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}misc`
])

function findStaticChunkPath(
  start: OutputChunk,
  targetFileName: string,
  byFileName: Map<string, OutputChunk>
): string[] {
  const queue: string[][] = [[start.fileName]]
  const visited = new Set([start.fileName])
  while (queue.length > 0) {
    const path = queue.shift()!
    const current = byFileName.get(path.at(-1)!)
    if (!current) {
      continue
    }
    for (const dep of current.imports) {
      if (dep === targetFileName) {
        return [...path, dep]
      }
      if (!visited.has(dep)) {
        visited.add(dep)
        queue.push([...path, dep])
      }
    }
  }
  return [start.fileName, targetFileName]
}

export function assertDeferredPluginAndBackendReadyIsolation(
  allMainChunks: readonly OutputChunk[],
  byFileName: Map<string, OutputChunk>,
  getModuleInfo: (id: string) => Rollup.ModuleInfo | null
): void {
  for (const chunk of allMainChunks) {
    if (PLUGIN_STARTUP_CHUNK_NAMES.has(chunk.name)) {
      const staticClosure = collectChunkClosure(chunk, byFileName, false)
      const leakedDomain = staticClosure.find((dep) =>
        PLUGIN_STARTUP_FORBIDDEN_CHUNKS.has(dep.name)
      )
      if (leakedDomain) {
        const path = findStaticChunkPath(chunk, leakedDomain.fileName, byFileName)
        throw new Error(
          `[main-chunk-budget-guard] "${chunk.name}" statically reaches heavy lazy chunk ` +
            `"${leakedDomain.fileName}" via ${path.join(' -> ')}. Keep plugin startup isolated.`
        )
      }
      continue
    }
    if (!PLUGIN_EXCLUDED_CHUNK_NAMES.has(chunk.name)) {
      continue
    }
    const staticClosure = collectChunkClosure(chunk, byFileName, false)
    const leakedPlugin = staticClosure.find((dep) => PLUGIN_CHUNK_NAMES.has(dep.name))
    if (leakedPlugin) {
      const path = findStaticChunkPath(chunk, leakedPlugin.fileName, byFileName)
      const caller = byFileName.get(path.at(-2) ?? '')
      const pluginModuleSet = new Set(Object.keys(leakedPlugin.modules))
      const edges: string[] = []
      if (caller) {
        for (const id of Object.keys(caller.modules)) {
          for (const depId of getModuleInfo(id)?.importedIds ?? []) {
            if (pluginModuleSet.has(depId)) {
              edges.push(`${id.split('/src/')[1] ?? id} -> ${depId.split('/src/')[1] ?? depId}`)
            }
          }
        }
      }
      throw new Error(
        `[main-chunk-budget-guard] "${chunk.name}" statically reaches plugin chunk ` +
          `"${leakedPlugin.fileName}" via ${path.join(' -> ')}` +
          `${edges.length > 0 ? ` (${edges.slice(0, 5).join('; ')})` : ''}. ` +
          `Keep startup and misc chunks independent of plugins.`
      )
    }
    if (chunk.name === `${PACKED_LAZY_CHUNK_PREFIX}backend-ready`) {
      const leakedDesktopCore = staticClosure.find(
        (dep) =>
          dep.name === 'packed-backend' ||
          dep.name === 'packed-backend-deferred' ||
          dep.name.startsWith('packed-backend-lazy-') ||
          dep.name === `${PACKED_LAZY_CHUNK_PREFIX}boot` ||
          dep.name === `${PACKED_LAZY_CHUNK_PREFIX}deferred` ||
          dep.name === `${PACKED_LAZY_CHUNK_PREFIX}misc`
      )
      if (leakedDesktopCore) {
        throw new Error(
          `[main-chunk-budget-guard] "${chunk.name}" statically reaches desktop-core chunk ` +
            `"${leakedDesktopCore.fileName}". Keep backend-owned boot isolated from desktop core.`
        )
      }
    }
  }
}
