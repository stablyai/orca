/**
 * Node module hooks for running a plugin's own tests in plain Node: `orca` and `orca/testing`
 * resolve to the files Orca ships beside this one, and plugin sources (.ts, .tsx, .mts, .jsx) are
 * transpiled and resolved exactly as Orca's build-less loader does, so a test runs the code Orca
 * runs. Bundled to resources/plugins/declarative/orca-test-hooks.mjs (see orca-test-register.mjs).
 */
import liveFs, { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { posix, resolve as pathResolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { pathInsidePluginRoot } from '../../../shared/plugins/artifacts/plugin-root-containment'
import { isPluginWorkerSourcePath } from '../../../shared/plugins/frames/plugin-frame-source-modules'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import { resolvePluginModuleSpecifierSync } from '../panels/frame-serving/plugin-frame-module-resolution'
import { formatPluginTranspileFailure } from '../panels/source-transpilation/plugin-source-transpile-failure'
import { transpilePluginSource } from '../panels/source-transpilation/plugin-source-transpiler'
import { pluginModuleCandidatePaths } from '../source-loading/plugin-module-candidate-paths'
import { transformPluginSource } from '../source-loading/plugin-source-sucrase-transform'
import {
  isOrcaSpecifier,
  pluginWorkerOrcaImportMessage
} from '../workers/child-runtime/plugin-worker-orca-import'

type ResolveResult = { url: string; shortCircuit?: boolean; format?: string }
type MaybePromise<T> = T | Promise<T>
type NextResolve = (specifier: string, context: ResolveContext) => MaybePromise<ResolveResult>
type ResolveContext = { parentURL?: string; conditions?: string[] }
type LoadResult = {
  format: string
  source?: string | ArrayBuffer | Uint8Array
  shortCircuit?: boolean
}
type NextLoad = (url: string, context: unknown) => MaybePromise<LoadResult>

const ORCA_FILES: Record<string, string> = {
  orca: './orca-runtime.mjs',
  'orca/jsx-runtime': './orca-runtime.mjs',
  'orca/jsx-dev-runtime': './orca-runtime.mjs',
  'orca/testing': './orca-testing.mjs'
}
const SOURCE_EXTENSION = /\.(?:tsx?|mts|jsx)$/i
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/i
const SCRIPT_FILE = /\.[cm]?[jt]sx?$/i
const syncHooks = Number(process.versions.node.split('.')[0]) >= 26

const urlSuffix = (url: string): string => {
  const [base] = url.split(/[?#]/, 1)
  return url.slice(base.length)
}

function sameDiskFile(a: string, b: string): boolean {
  if (a === b) {
    return true
  }
  if (!a.startsWith('file:') || !b.startsWith('file:') || urlSuffix(a) !== urlSuffix(b)) {
    return false
  }
  try {
    return realpathSync(fileURLToPath(a)) === realpathSync(fileURLToPath(b))
  } catch {
    return false
  }
}

const isSyntheticUrl = (url: string): boolean =>
  !url.startsWith('file:') && !url.startsWith('node:')

const DEFAULT_RESOLVE_MISS = new Set([
  'ERR_MODULE_NOT_FOUND',
  'ERR_UNSUPPORTED_DIR_IMPORT',
  'ERR_INVALID_FILE_URL_PATH',
  'ERR_INVALID_MODULE_SPECIFIER'
])

const errorCode = (error: unknown): string | undefined =>
  typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined

function nodeDefaultResolveUrl(specifier: string, parentURL?: string): string | null {
  try {
    if (specifier.startsWith('/')) {
      const [pathPart] = specifier.split(/[?#]/, 1)
      return (
        pathToFileURL(pathResolve('/', decodeURIComponent(pathPart))).href +
        specifier.slice(pathPart.length)
      )
    }
    return parentURL ? new URL(specifier, parentURL).href : null
  } catch {
    return null
  }
}

const utf8 = new TextDecoder()

function sourceToString(source: string | ArrayBuffer | Uint8Array): string {
  return typeof source === 'string' ? source : utf8.decode(source)
}

function loadPluginModule(
  url: string,
  context: unknown,
  nextLoad: NextLoad,
  transpile: (source: string) => string
): LoadResult {
  let source: string | undefined
  // Why check `liveFs.readFileSync`: Node's defaultLoad reads through it, so a test mock would poison it.
  if (syncHooks && liveFs.readFileSync === readFileSync) {
    // Why `format: 'module'`: lets Node's defaultLoad read `.tsx`/`.jsx` and `--no-strip-types`
    // files for downstream loaders, and keeps loaders like `tsx` in ESM mode.
    const nextContext =
      typeof context === 'object' && context !== null
        ? { ...context, format: 'module' }
        : { format: 'module' }
    let loaded: MaybePromise<LoadResult> | undefined
    try {
      loaded = nextLoad(url, nextContext)
    } catch (error) {
      if (errorCode(error) !== 'ERR_UNKNOWN_FILE_EXTENSION') {
        throw error
      }
    }
    if (loaded !== undefined && !(loaded instanceof Promise)) {
      if (loaded.format === 'commonjs') {
        // Plugin sources are always ESM; ignore CommonJS output from a downstream loader.
      } else if (
        loaded.format !== 'module' &&
        loaded.format !== 'module-typescript' &&
        loaded.format !== 'commonjs-typescript'
      ) {
        return loaded
      } else if (loaded.source !== undefined) {
        source = sourceToString(loaded.source)
      }
    }
  }
  return {
    format: 'module',
    source: transpile(source ?? readFileSync(fileURLToPath(url), 'utf8')),
    shortCircuit: true
  }
}

/** The plugin folder under test; files outside it (and node_modules) load as Node loads them.
 *  Real path, because Node's module URLs are (macOS /var is /private/var). */
const pluginRoot = realpathSync(process.env.ORCA_PLUGIN_TEST_ROOT ?? process.cwd())

function pluginRelativePath(url: string): string | null {
  if (!url.startsWith('file:')) {
    return null
  }
  const path = pathInsidePluginRoot(pluginRoot, fileURLToPath(url))
  if (path === null || path.split(sep).includes('node_modules')) {
    return null
  }
  return path.split(sep).join(posix.sep)
}

const isFile = (path: string): boolean => existsSync(path) && statSync(path).isFile()

/** The manifest's worker `main`, as a file URL; null when the plugin has none. */
function workerEntryUrl(): string | null {
  try {
    const manifest = parseJsonWithoutByteOrderMark(
      readFileSync(`${pluginRoot}${sep}orca-plugin.json`, 'utf8')
    )
    const main =
      typeof manifest === 'object' && manifest !== null && 'main' in manifest ? manifest.main : null
    return typeof main === 'string'
      ? pathToFileURL(`${pluginRoot}${sep}${main.split(/[\\/]/).join(sep)}`).href
      : null
  } catch {
    return null
  }
}

/** The worker's module graph: its files load and resolve as Orca's worker host does, not as
 *  frame modules (Node resolution, packages allowed, `.ts`/`.mts` only, no `orca` at run time). */
const workerModules = new Set<string>()
const workerEntry = workerEntryUrl()
if (workerEntry) {
  workerModules.add(workerEntry)
}

function resolveWorkerImport(
  specifier: string,
  context: ResolveContext,
  nextResolve: NextResolve
): MaybePromise<ResolveResult> {
  if (isOrcaSpecifier(specifier)) {
    throw new Error(pluginWorkerOrcaImportMessage(specifier))
  }
  const track = (result: ResolveResult): ResolveResult => {
    if (pluginRelativePath(result.url) !== null) {
      workerModules.add(result.url)
    }
    return result
  }
  const recover = (error: unknown): ResolveResult => {
    if (!specifier.startsWith('./') && !specifier.startsWith('../')) {
      throw error
    }
    const target = new URL(specifier, context.parentURL)
    const found = pluginModuleCandidatePaths(target.pathname)
      .map((candidate) => Object.assign(new URL(target.href), { pathname: candidate }))
      .find((url) => pluginRelativePath(url.href) !== null && isFile(fileURLToPath(url)))
    if (!found) {
      throw error
    }
    return track({ url: found.href, shortCircuit: true })
  }
  try {
    const result = nextResolve(specifier, context)
    return result instanceof Promise ? result.then(track, recover) : track(result)
  } catch (error) {
    return recover(error)
  }
}

export function resolve(
  specifier: string,
  context: ResolveContext,
  nextResolve: NextResolve
): MaybePromise<ResolveResult> {
  const orcaFile = ORCA_FILES[specifier]
  if (orcaFile) {
    return { url: new URL(orcaFile, import.meta.url).href, shortCircuit: true }
  }
  if (context.parentURL && workerModules.has(context.parentURL)) {
    return resolveWorkerImport(specifier, context, nextResolve)
  }
  const parent = context.parentURL ? pluginRelativePath(context.parentURL) : null
  // Only a plugin's own module imports by Orca's rules; the entry point's parent is a folder.
  const from = parent !== null && SCRIPT_FILE.test(parent) ? parent : null
  const relativeImport = specifier.startsWith('.') || specifier.startsWith('/')
  // Tests may import any package Node can; plugin sources get Orca's rules, so a test fails where
  // Orca would refuse the import.
  if (from === null || specifier.startsWith('node:') || (TEST_FILE.test(from) && !relativeImport)) {
    return nextResolve(specifier, context)
  }
  const resolution = resolvePluginModuleSpecifierSync(from, specifier, (candidate) =>
    isFile(`${pluginRoot}${sep}${candidate.split(posix.sep).join(sep)}`)
  )
  const canDelegate = syncHooks && Array.isArray(context.conditions)
  if (resolution.kind === 'refuse') {
    if (canDelegate) {
      try {
        const delegated = nextResolve(specifier, context)
        if (!(delegated instanceof Promise) && isSyntheticUrl(delegated.url)) {
          return delegated
        }
      } catch {
        // Refused imports always fail here; prefer Orca's refusal message over defaultResolve errors.
      }
    }
    throw new Error(`${from}: ${resolution.reason}`)
  }
  if (resolution.kind === 'keep') {
    return nextResolve(specifier, context)
  }
  const [pathPart] = resolution.specifier.split(/[?#]/, 1)
  const suffix = resolution.specifier.slice(pathPart.length)
  const target = posix.join(posix.dirname(from), decodeURIComponent(pathPart))
  const orcaUrl =
    pathToFileURL(`${pluginRoot}${sep}${target.split(posix.sep).join(sep)}`).href + suffix
  if (canDelegate) {
    try {
      const delegated = nextResolve(specifier, context)
      const defaultUrl = nodeDefaultResolveUrl(specifier, context.parentURL)
      if (
        !(delegated instanceof Promise) &&
        !sameDiskFile(delegated.url, orcaUrl) &&
        !(defaultUrl !== null && sameDiskFile(delegated.url, defaultUrl))
      ) {
        return delegated
      }
    } catch (error) {
      if (!DEFAULT_RESOLVE_MISS.has(errorCode(error) ?? '')) {
        throw error
      }
    }
  }
  return { url: orcaUrl, shortCircuit: true }
}

export function load(url: string, context: unknown, nextLoad: NextLoad): MaybePromise<LoadResult> {
  const path = pluginRelativePath(url)
  if (path !== null && workerModules.has(url)) {
    // Why ESM: Orca's worker host loads `.ts` as a module whatever package.json says.
    return isPluginWorkerSourcePath(path)
      ? loadPluginModule(url, context, nextLoad, (source) => transformPluginSource(path, source))
      : nextLoad(url, context)
  }
  if (path === null || !SOURCE_EXTENSION.test(path)) {
    return nextLoad(url, context)
  }
  return loadPluginModule(url, context, nextLoad, (source) => {
    const transpiled = transpilePluginSource(path, source)
    if (!transpiled.ok) {
      throw new SyntaxError(formatPluginTranspileFailure(path, transpiled.message))
    }
    return transpiled.code
  })
}

// `orca plugin check` imports this bundle for its static editor check; Node's hooks ignore it.
export { checkPluginEditorEntry } from './plugin-editor-static-check'

/** The same transform, for a Vite plugin (`orca plugin test` with the plugin's own vitest). */
export function transformPluginSourceForTest(path: string, source: string): string {
  const transpiled = transpilePluginSource(path, source)
  if (!transpiled.ok) {
    throw new SyntaxError(formatPluginTranspileFailure(path, transpiled.message))
  }
  return transpiled.code
}
