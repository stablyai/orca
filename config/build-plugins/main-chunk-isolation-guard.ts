import type { Rollup } from 'vite'
import {
  BACKEND_BROWSER_COMMAND_ROOT_SUFFIXES,
  BACKEND_BROWSER_HOST_ROOT_SUFFIXES,
  BACKEND_BROWSER_ROOT_SUFFIXES,
  BACKEND_ACTION_ROOT_SUFFIXES,
  BACKEND_TOOL_ROOT_SUFFIXES,
  BACKEND_AFTER_PAINT_ROOT_SUFFIXES,
  BACKEND_READY_BOOT_ROOT_SUFFIXES,
  DESKTOP_BOOT_ROOT_SUFFIXES,
  FORBIDDEN_BACKEND_READY_DESKTOP_CORE_MODULE_SUFFIXES,
  FORBIDDEN_DEFERRED_PLUGIN_MODULE_SUFFIXES,
  FORBIDDEN_PLUGIN_CATALOG_MODULE_SUFFIXES,
  FORBIDDEN_PRE_READY_MODULE_SUFFIXES,
  PLUGIN_STARTUP_ROOT_SUFFIXES,
  PRE_READY_LEAF_ROOT_SUFFIXES
} from './main-chunk-classification-rules'
import {
  MAIN_LAZY_DOMAIN_RULES,
  normalizeModulePath,
  PACKED_BACKEND_LAZY_CHUNK_PREFIX,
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

const DESKTOP_STARTUP_CHUNK_NAMES = new Set([
  `${PACKED_LAZY_CHUNK_PREFIX}boot`,
  `${PACKED_LAZY_CHUNK_PREFIX}deferred`,
  'packed-backend',
  'packed-backend-deferred'
])

const BACKEND_AFTER_PAINT_CHUNKS = new Set([
  `${PACKED_LAZY_CHUNK_PREFIX}backend-after-paint`,
  'packed-backend-after-paint'
])

const BACKEND_ON_DEMAND_CHUNKS = new Set([
  'main-lazy-backend-browser-host',
  'packed-backend-browser-host',
  'main-lazy-backend-browser-commands',
  'packed-backend-browser-commands',
  'main-lazy-backend-browser',
  'packed-backend-browser',
  `${PACKED_LAZY_CHUNK_PREFIX}backend-actions`,
  `${PACKED_LAZY_CHUNK_PREFIX}backend-tools`,
  'packed-backend-actions',
  'packed-backend-tools',
  'packed-backend-action-shared',
  'packed-backend-tool-shared'
])

const PLUGIN_EXCLUDED_CHUNK_NAMES = new Set([
  ...DESKTOP_STARTUP_CHUNK_NAMES,
  'main-startup',
  `${PACKED_LAZY_CHUNK_PREFIX}pre-ready`,
  `${PACKED_LAZY_CHUNK_PREFIX}backend-ready`,
  `${PACKED_LAZY_CHUNK_PREFIX}misc`,
  'packed-backend-bootstrap',
  'packed-backend-startup',
  'packed-backend-ready',
  `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}misc`,
  'packed-backend-runtime'
])

const PLUGIN_STARTUP_CHUNK_NAMES = new Set([
  `${PACKED_LAZY_CHUNK_PREFIX}plugin-startup`,
  'packed-backend-plugin-startup'
])

const PLUGIN_CHUNK_NAMES = new Set([
  ...PLUGIN_STARTUP_CHUNK_NAMES,
  `${PACKED_LAZY_CHUNK_PREFIX}plugin-catalog`,
  `${PACKED_LAZY_CHUNK_PREFIX}plugins`,
  'packed-backend-lazy-plugins'
])

const STARTUP_FORBIDDEN_CHUNKS = new Set([
  'node-cli',
  `${PACKED_LAZY_CHUNK_PREFIX}wsl-startup`,
  `${PACKED_LAZY_CHUNK_PREFIX}plugin-catalog`,
  ...MAIN_LAZY_DOMAIN_RULES.map((rule) => rule.chunk),
  `${PACKED_LAZY_CHUNK_PREFIX}misc`
])

const isStartupForbiddenChunk = (name: string): boolean =>
  STARTUP_FORBIDDEN_CHUNKS.has(name) || name.startsWith(PACKED_BACKEND_LAZY_CHUNK_PREFIX)

const PRE_READY_FORBIDDEN_CHUNKS = new Set([
  ...DESKTOP_STARTUP_CHUNK_NAMES,
  ...BACKEND_AFTER_PAINT_CHUNKS,
  `${PACKED_LAZY_CHUNK_PREFIX}backend-ready`,
  'packed-backend-ready'
])

function findForbiddenModuleInClosure(
  closure: readonly OutputChunk[],
  forbiddenSuffixes: readonly string[]
): { chunk: OutputChunk; moduleId: string } | null {
  for (const dep of closure) {
    for (const id of Object.keys(dep.modules)) {
      const normalized = normalizeModulePath(id)
      if (forbiddenSuffixes.some((suffix) => normalized.endsWith(suffix))) {
        return { chunk: dep, moduleId: normalized }
      }
    }
  }
  return null
}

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

export function describeImport(
  root: OutputChunk,
  target: OutputChunk,
  byFileName: Map<string, OutputChunk>,
  getModuleInfo: (id: string) => Rollup.ModuleInfo | null
): string {
  const path = findStaticChunkPath(root, target.fileName, byFileName)
  const caller = byFileName.get(path.at(-2) ?? '')
  const targetModules = new Set(Object.keys(target.modules))
  const edges: string[] = []
  if (caller) {
    for (const id of Object.keys(caller.modules)) {
      for (const depId of getModuleInfo(id)?.importedIds ?? []) {
        if (targetModules.has(depId)) {
          edges.push(`${id.split('/src/')[1] ?? id} -> ${depId.split('/src/')[1] ?? depId}`)
        }
      }
    }
  }
  const imports = edges.length > 0 ? ` (${edges.slice(0, 5).join('; ')})` : ''
  return `"${target.fileName}" via ${path.join(' -> ')}${imports}`
}

const ACTION_ROOTS = [
  ...BACKEND_BROWSER_COMMAND_ROOT_SUFFIXES,
  ...BACKEND_BROWSER_HOST_ROOT_SUFFIXES,
  ...BACKEND_ACTION_ROOT_SUFFIXES,
  ...BACKEND_TOOL_ROOT_SUFFIXES
]

// Shared browser dependencies can move into ready chunks and trip the smaller budget first.
export function describeStartupImports(
  chunks: ReadonlySet<OutputChunk>,
  getModuleInfo: (id: string) => Rollup.ModuleInfo | null
): string {
  const modules = new Map([...chunks].flatMap((chunk) => Object.entries(chunk.modules)))
  const roots: string[] = []
  const largest: string[] = []
  for (const [id] of [...modules].sort((a, b) => b[1].renderedLength - a[1].renderedLength)) {
    const path = normalizeModulePath(id)
    if (!path.includes('/src/main/')) {
      continue
    }
    const isRoot = ACTION_ROOTS.some((suffix) => path.endsWith(suffix))
    if (!isRoot && largest.length >= 3) {
      continue
    }
    const caller = getModuleInfo(id)?.importers.find((parent) => modules.has(parent))
    if (caller) {
      const edge = `"${path.split('/src/').pop()}" via "${normalizeModulePath(caller).split('/src/').pop()}"`
      if (isRoot) {
        roots.push(edge)
      } else {
        largest.push(edge)
      }
    }
  }
  return `Largest static main imports: ${largest.join(', ')}. Shared on-demand roots: ${roots.join(', ')}.`
}

export function assertDeferredPluginAndBackendReadyIsolation(
  allMainChunks: readonly OutputChunk[],
  byFileName: Map<string, OutputChunk>,
  getModuleInfo: (id: string) => Rollup.ModuleInfo | null,
  guardedEntryChunks: readonly OutputChunk[] = []
): { backendStartup: ReadonlySet<OutputChunk>; browserStartup: ReadonlySet<OutputChunk> } {
  const browserStartup = new Set<OutputChunk>()
  const backendStartup = new Set<OutputChunk>()
  const includeBackendStartup = (closure: readonly OutputChunk[]): void => {
    for (const dep of closure) {
      if (dep.name === 'packed-workers-pdf' || BACKEND_ON_DEMAND_CHUNKS.has(dep.name)) {
        throw new Error(
          `[main-chunk-budget-guard] Backend startup loads ${describeImport(closure[0], dep, byFileName, getModuleInfo)} before first use. ` +
            'Defer the import or add the required startup helper to BACKEND_READY_BOOT_ROOT_SUFFIXES in main-chunk-classification-rules.ts.'
        )
      }
      backendStartup.add(dep)
    }
  }

  const assertNoPluginLeak = (root: OutputChunk, staticClosure: readonly OutputChunk[]): void => {
    const leakedPlugin = staticClosure.find((dep) => PLUGIN_CHUNK_NAMES.has(dep.name))
    if (leakedPlugin) {
      throw new Error(
        `[main-chunk-budget-guard] "${root.name}" statically reaches plugin chunk ${describeImport(root, leakedPlugin, byFileName, getModuleInfo)}. ` +
          `Keep startup and misc chunks independent of plugins.`
      )
    }
    const leakedModule = findForbiddenModuleInClosure(
      staticClosure,
      FORBIDDEN_DEFERRED_PLUGIN_MODULE_SUFFIXES
    )
    if (leakedModule) {
      throw new Error(
        `[main-chunk-budget-guard] "${root.name}" statically contains deferred plugin module ` +
          `"${leakedModule.moduleId.split('/src/')[1] ?? leakedModule.moduleId}" in ` +
          `"${leakedModule.chunk.fileName}". Keep entry, boot, and misc closures independent of plugins.`
      )
    }
  }

  const assertPreReadyIsolated = (chunk: OutputChunk, staticClosure: readonly OutputChunk[]) => {
    const leakedPreReady = staticClosure.find(
      (dep) => PRE_READY_FORBIDDEN_CHUNKS.has(dep.name) || isStartupForbiddenChunk(dep.name)
    )
    if (leakedPreReady) {
      const path = findStaticChunkPath(chunk, leakedPreReady.fileName, byFileName)
      throw new Error(
        `[main-chunk-budget-guard] "${chunk.name}" statically reaches heavy chunk ` +
          `"${leakedPreReady.fileName}" via ${path.join(' -> ')}. Keep pre-ready helpers isolated from controller/menu chunks.`
      )
    }
    const leakedPreReadyModule = findForbiddenModuleInClosure(
      staticClosure,
      FORBIDDEN_PRE_READY_MODULE_SUFFIXES
    )
    if (leakedPreReadyModule) {
      throw new Error(
        `[main-chunk-budget-guard] "${chunk.name}" statically contains controller/menu/boot module ` +
          `"${leakedPreReadyModule.moduleId.split('/src/')[1] ?? leakedPreReadyModule.moduleId}" in ` +
          `"${leakedPreReadyModule.chunk.fileName}". Keep pre-ready helpers isolated from controller/menu chunks.`
      )
    }
  }

  const assertBackendDesktopIsolated = (
    chunk: OutputChunk,
    staticClosure: readonly OutputChunk[]
  ) => {
    const leakedDesktopCore = staticClosure.find(
      (dep) =>
        DESKTOP_STARTUP_CHUNK_NAMES.has(dep.name) ||
        dep.name.startsWith(PACKED_BACKEND_LAZY_CHUNK_PREFIX) ||
        dep.name === `${PACKED_LAZY_CHUNK_PREFIX}browser` ||
        dep.name === `${PACKED_LAZY_CHUNK_PREFIX}misc`
    )
    if (leakedDesktopCore) {
      throw new Error(
        `[main-chunk-budget-guard] "${chunk.name}" statically reaches desktop-core chunk ` +
          `"${leakedDesktopCore.fileName}". Keep backend-owned desktop code isolated from desktop core.`
      )
    }
    const leakedDesktopModule = findForbiddenModuleInClosure(
      staticClosure,
      FORBIDDEN_BACKEND_READY_DESKTOP_CORE_MODULE_SUFFIXES
    )
    if (leakedDesktopModule) {
      throw new Error(
        `[main-chunk-budget-guard] "${chunk.name}" statically contains desktop-core module ` +
          `"${leakedDesktopModule.moduleId.split('/src/')[1] ?? leakedDesktopModule.moduleId}" in ` +
          `"${leakedDesktopModule.chunk.fileName}". Keep backend-owned desktop code isolated from desktop core.`
      )
    }
  }

  const assertStartupIsolated = (chunk: OutputChunk, staticClosure: readonly OutputChunk[]) => {
    const leakedDomain = staticClosure.find((dep) => isStartupForbiddenChunk(dep.name))
    if (leakedDomain) {
      const path = findStaticChunkPath(chunk, leakedDomain.fileName, byFileName)
      const phase = DESKTOP_STARTUP_CHUNK_NAMES.has(chunk.name) ? 'desktop' : 'plugin'
      throw new Error(
        `[main-chunk-budget-guard] "${chunk.name}" statically reaches heavy lazy chunk ` +
          `"${leakedDomain.fileName}" via ${path.join(' -> ')}. Keep ${phase} startup isolated.`
      )
    }
    const leakedCatalog = findForbiddenModuleInClosure(
      staticClosure,
      FORBIDDEN_PLUGIN_CATALOG_MODULE_SUFFIXES
    )
    if (leakedCatalog) {
      throw new Error(
        `[main-chunk-budget-guard] "${chunk.name}" statically contains catalog/management module ` +
          `"${leakedCatalog.moduleId.split('/src/')[1] ?? leakedCatalog.moduleId}" in "${leakedCatalog.chunk.fileName}".`
      )
    }
  }

  const windowRoots = [...DESKTOP_BOOT_ROOT_SUFFIXES, ...BACKEND_READY_BOOT_ROOT_SUFFIXES]
  const backendRoots = [...BACKEND_READY_BOOT_ROOT_SUFFIXES, ...BACKEND_AFTER_PAINT_ROOT_SUFFIXES]
  for (const chunk of byFileName.values()) {
    const normalizedIds = Object.keys(chunk.modules).map(normalizeModulePath)
    for (const leafSuffix of PRE_READY_LEAF_ROOT_SUFFIXES) {
      if (normalizedIds.some((id) => id.endsWith(leafSuffix))) {
        if (chunk.name !== `${PACKED_LAZY_CHUNK_PREFIX}pre-ready`) {
          throw new Error(
            `[main-chunk-budget-guard] pre-ready leaf module "${leafSuffix}" must live in ` +
              `"${PACKED_LAZY_CHUNK_PREFIX}pre-ready", found in "${chunk.fileName}".`
          )
        }
        const closure = collectChunkClosure(chunk, byFileName, false)
        assertPreReadyIsolated(chunk, closure)
        includeBackendStartup(closure)
      }
    }
    if (BACKEND_BROWSER_ROOT_SUFFIXES.some((s) => normalizedIds.some((id) => id.endsWith(s)))) {
      const closure = collectChunkClosure(chunk, byFileName, false)
      assertBackendDesktopIsolated(chunk, closure)
      assertNoPluginLeak(chunk, closure)
      for (const dep of closure) {
        browserStartup.add(dep)
      }
    }
    if (ACTION_ROOTS.some((suffix) => normalizedIds.some((id) => id.endsWith(suffix)))) {
      const closure = collectChunkClosure(chunk, byFileName, false)
      assertBackendDesktopIsolated(chunk, closure)
      assertNoPluginLeak(chunk, closure)
    }
    if (backendRoots.some((suffix) => normalizedIds.some((id) => id.endsWith(suffix)))) {
      const closure = collectChunkClosure(chunk, byFileName, false)
      includeBackendStartup(closure)
      assertBackendDesktopIsolated(chunk, closure)
      assertNoPluginLeak(chunk, closure)
    }
    if (PLUGIN_STARTUP_ROOT_SUFFIXES.some((s) => normalizedIds.some((id) => id.endsWith(s)))) {
      assertStartupIsolated(chunk, collectChunkClosure(chunk, byFileName, false))
    }
    if (windowRoots.some((suffix) => normalizedIds.some((id) => id.endsWith(suffix)))) {
      const closure = collectChunkClosure(chunk, byFileName, false)
      assertNoPluginLeak(chunk, closure)
      const early = closure.find((dep) => BACKEND_AFTER_PAINT_CHUNKS.has(dep.name))
      if (early) {
        throw new Error(
          `[main-chunk-budget-guard] "${chunk.name}" loads "${early.fileName}" before paint`
        )
      }
    }
  }

  for (const entry of guardedEntryChunks) {
    const staticClosure = collectChunkClosure(entry, byFileName, false)
    assertNoPluginLeak(entry, staticClosure)
    if (entry.name === 'index') {
      assertPreReadyIsolated(entry, staticClosure)
      includeBackendStartup(staticClosure)
    }
  }

  for (const chunk of allMainChunks) {
    if (PLUGIN_STARTUP_CHUNK_NAMES.has(chunk.name)) {
      assertStartupIsolated(chunk, collectChunkClosure(chunk, byFileName, false))
      continue
    }
    if (!PLUGIN_EXCLUDED_CHUNK_NAMES.has(chunk.name)) {
      continue
    }
    const staticClosure = collectChunkClosure(chunk, byFileName, false)
    assertNoPluginLeak(chunk, staticClosure)
    if (DESKTOP_STARTUP_CHUNK_NAMES.has(chunk.name)) {
      assertStartupIsolated(chunk, staticClosure)
    }
    if (chunk.name === `${PACKED_LAZY_CHUNK_PREFIX}pre-ready`) {
      assertPreReadyIsolated(chunk, staticClosure)
    }
    if (
      chunk.name === `${PACKED_LAZY_CHUNK_PREFIX}backend-ready` ||
      chunk.name === 'packed-backend-ready'
    ) {
      assertBackendDesktopIsolated(chunk, staticClosure)
    }
  }
  return { backendStartup, browserStartup }
}
