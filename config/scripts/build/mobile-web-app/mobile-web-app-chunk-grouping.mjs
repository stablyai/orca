import { basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isAppScreenKey } from '../../mobile-web-app/mobile-web-app-route-manifest.mjs'

const mobileDir = fileURLToPath(new URL('../../../../mobile', import.meta.url))

export const ROUTE_ENTRY_NAMESPACE = 'orca-route-entry'

// Expo's two direct evals (branches the page never runs) and all they import. A direct eval can read every name
// in its chunk, so the minifier shortens none there; in the boot chunk that cost ~280 KB.
export const DIRECT_EVAL_MODULES =
  /[\\/](?:expo-modules-core[\\/]build[\\/]uuid[\\/](?:uuid\.web|uuid\.types|lib[\\/]\w+)|expo[\\/]build[\\/]async-require[\\/](?:fetchThenEvalJs|fetchAsync|errors))\.js$/

// The bundler writes an image or font import as CommonJS, but its body is only the file's URL.
const FILE_URL_INPUT = /\.(?:png|jpe?g|gif|webp|svg|woff2)$/

export const isScriptOutput = (path) => path.endsWith('.js')

// Budget entry plus transitive static imports, stopping at dynamic imports; entry-only limits let shared initial chunks grow unseen.
export function entryStaticClosure(metafile, entryOutputPath) {
  const reached = new Set([entryOutputPath])
  for (const current of reached) {
    for (const imported of metafile.outputs[current]?.imports ?? []) {
      if (imported.kind !== 'import-statement' || reached.has(imported.path)) {
        continue
      }
      reached.add(imported.path)
    }
  }
  return reached
}

/** Each route module's scripts that boot does not run, in the order a browser runs them: imports first. */
export function routeScriptsInRunOrder(metafile, entryOutputPath) {
  const routes = new Map()
  for (const [routePath, { entryPoint }] of Object.entries(metafile.outputs)) {
    if (!entryPoint?.startsWith(`${ROUTE_ENTRY_NAMESPACE}:`)) {
      continue
    }
    const seen = entryStaticClosure(metafile, entryOutputPath)
    const scripts = []
    const visit = (path) => {
      if (seen.has(path)) {
        return
      }
      seen.add(path)
      for (const { kind, path: imported } of metafile.outputs[path]?.imports ?? []) {
        if (kind === 'import-statement') {
          visit(imported)
        }
      }
      scripts.push(path)
    }
    visit(routePath)
    routes.set(entryPoint.slice(ROUTE_ENTRY_NAMESPACE.length + 1), scripts)
  }
  return routes
}

// The bundler cuts a chunk per set of routes sharing a module; one this small costs more as a request than as code every route loads.
// 18 KiB (was 16): ListGroup's shared chunk outgrew 16 and un-merged 16 chunks; owner approved.
const MERGED_SHARED_CHUNK_MAX_BYTES = 18 * 1024

// A chunk most routes already load merges past the size cap while bytes x (routes not loading it) / routes stays under this;
// a hard cap alone un-merges every chunk importing it once it crosses.
const MERGED_WIDELY_SHARED_UNUSED_MAX_BYTES = 4 * 1024

// Small or widely loaded route-shared chunks whose static imports already load at boot or merge too, so merging adds only their own bytes.
// ESM and file URLs only: a bare import runs a CommonJS module's body at route load, not where its importer first needs it.
export function sharedModulesToMerge(metafile, entryOutputPath) {
  const { inputs, outputs } = metafile
  const boot = entryStaticClosure(metafile, entryOutputPath)
  const routeEntries = Object.entries(outputs).filter(([, output]) =>
    output.entryPoint?.startsWith(`${ROUTE_ENTRY_NAMESPACE}:`)
  )
  // How many routes statically load each output; merging makes every route load it.
  const routeReach = new Map()
  for (const [routePath] of routeEntries) {
    for (const path of entryStaticClosure(metafile, routePath)) {
      routeReach.set(path, (routeReach.get(path) ?? 0) + 1)
    }
  }
  const costsLittleMerged = (path, bytes) =>
    bytes <= MERGED_SHARED_CHUNK_MAX_BYTES ||
    (bytes * (routeEntries.length - routeReach.get(path))) / routeEntries.length <=
      MERGED_WIDELY_SHARED_UNUSED_MAX_BYTES
  const merged = new Set(
    Object.entries(outputs)
      .filter(
        ([path, output]) =>
          isScriptOutput(path) &&
          !output.entryPoint &&
          !boot.has(path) &&
          routeReach.has(path) &&
          costsLittleMerged(path, output.bytes) &&
          Object.keys(output.inputs).every(
            (input) => inputs[input]?.format === 'esm' || FILE_URL_INPUT.test(input)
          )
      )
      .map(([path]) => path)
  )
  const importsUnmerged = (path) =>
    outputs[path].imports.some(
      ({ kind, path: imported }) =>
        kind === 'import-statement' && !boot.has(imported) && !merged.has(imported)
    )
  for (let dropped = true; dropped;) {
    dropped = false
    for (const path of merged) {
      if (importsUnmerged(path)) {
        merged.delete(path)
        dropped = true
      }
    }
  }
  return [...merged]
    .flatMap((path) => Object.keys(outputs[path].inputs))
    .sort()
    .map((input) => resolve(mobileDir, input))
}

// Small code left over because it imports a chunk too big to merge joins that chunk: every route loading it loads both anyway.
// 10 KiB (was 8): the code the session's diff tab shares with the review outgrew 8 and became a file of its own.
const ABSORBED_CHUNK_MAX_BYTES = 10 * 1024
// Mean bytes per route that absorbing one chunk may add, for routes loading the host but not the chunk.
const ABSORBED_UNUSED_MAX_BYTES = 1024

/** Module groups that should each be one chunk: a shared chunk plus the small chunks it absorbs. */
export function chunksToAbsorb(metafile, entryOutputPath, mergedModules) {
  const { inputs, outputs } = metafile
  const boot = entryStaticClosure(metafile, entryOutputPath)
  const merged = new Set(mergedModules)
  const modulesOf = (path) =>
    Object.keys(outputs[path].inputs).map((input) => resolve(mobileDir, input))
  const loadedEverywhere = (path) =>
    boot.has(path) || modulesOf(path).some((module) => merged.has(module))
  const routes = Object.keys(outputs).filter((path) =>
    outputs[path].entryPoint?.startsWith(`${ROUTE_ENTRY_NAMESPACE}:`)
  )
  const reach = new Map()
  for (const route of routes) {
    for (const path of entryStaticClosure(metafile, route)) {
      reach.set(path, (reach.get(path) ?? 0) + 1)
    }
  }
  const shared = Object.keys(outputs).filter(
    (path) =>
      isScriptOutput(path) &&
      !outputs[path].entryPoint &&
      reach.has(path) &&
      !loadedEverywhere(path)
  )
  const candidates = new Set(shared)
  const hostOf = new Map()
  const rootOf = (path) => (hostOf.has(path) ? rootOf(hostOf.get(path)) : path)
  const hosts = new Set()
  const small = shared
    .filter(
      (path) =>
        outputs[path].bytes <= ABSORBED_CHUNK_MAX_BYTES &&
        Object.keys(outputs[path].inputs).every((input) => inputs[input]?.format === 'esm')
    )
    .sort((left, right) => outputs[left].bytes - outputs[right].bytes || (left < right ? -1 : 1))
  for (const path of small) {
    if (hosts.has(path)) {
      continue
    }
    const needed = outputs[path].imports
      .filter(
        ({ kind, path: imported }) => kind === 'import-statement' && !loadedEverywhere(imported)
      )
      .map(({ path: imported }) => imported)
    // The host must already load everything else the chunk needs, or its routes would load more chunks (or a cycle).
    const host = needed.find((imported) => {
      const closure = entryStaticClosure(metafile, imported)
      const root = rootOf(imported)
      const unusedBytes =
        (outputs[path].bytes * (reach.get(root) - reach.get(path))) / routes.length
      return (
        candidates.has(imported) &&
        unusedBytes <= ABSORBED_UNUSED_MAX_BYTES &&
        needed.every((other) => closure.has(other))
      )
    })
    if (host) {
      hostOf.set(path, host)
      hosts.add(rootOf(host))
    }
  }
  const groups = new Map([...hosts].map((host) => [rootOf(host), modulesOf(rootOf(host))]))
  for (const path of hostOf.keys()) {
    groups.get(rootOf(path)).push(...modulesOf(path))
  }
  return [...groups.values()].map((modules) => modules.sort())
}

// The files only the app's own screens (Home, Settings) reach, which a released phone never needs.
export function appScreenOutputs(metafile, routes, entryOutputPath) {
  const appModules = new Set(
    routes.filter(({ key }) => isAppScreenKey(key)).map(({ module }) => module)
  )
  const reach = (stopsAt) => {
    const reached = new Set([entryOutputPath])
    for (const current of reached) {
      for (const { path } of metafile.outputs[current]?.imports ?? []) {
        if (metafile.outputs[path] !== undefined && !stopsAt(metafile.outputs[path])) {
          reached.add(path)
        }
      }
    }
    return reached
  }
  const computers = reach(
    ({ entryPoint }) =>
      entryPoint?.startsWith(`${ROUTE_ENTRY_NAMESPACE}:`) === true &&
      appModules.has(entryPoint.slice(ROUTE_ENTRY_NAMESPACE.length + 1))
  )
  return new Set(
    [...reach(() => false)].filter((path) => !computers.has(path)).map((path) => basename(path))
  )
}
