/**
 * Node module hooks for running a plugin's own tests in plain Node: `orca` and `orca/testing`
 * resolve to the files Orca ships beside this one, and plugin sources (.ts, .tsx, .mts, .jsx) are
 * transpiled and resolved exactly as Orca's build-less loader does, so a test runs the code Orca
 * runs. Bundled to resources/plugins/declarative/orca-test-hooks.mjs (see orca-test-register.mjs).
 */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { posix, sep } from 'node:path'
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

export type ResolveResult = {
  url: string
  shortCircuit?: boolean
  format?: string | null
  importAttributes?: Record<string, string>
}
export type MaybePromise<T> = T | Promise<T>
export type ResolveContext = {
  parentURL?: string
  conditions?: string[]
  importAttributes?: Record<string, string>
}
export type NextResolve = (
  specifier: string,
  context: ResolveContext
) => MaybePromise<ResolveResult>
export type LoadResult = {
  format: string | null
  source?: string | ArrayBuffer | Uint8Array
  shortCircuit?: boolean
}
export type NextLoad = (url: string, context: unknown) => MaybePromise<LoadResult>

export type ResolvePlan =
  | { kind: 'orca'; url: string }
  | { kind: 'rewrite'; url: string; format?: string }
  | { kind: 'refuse'; message: string }
  | { kind: 'worker-refuse'; message: string }
  | { kind: 'worker' }
  | { kind: 'passthrough' }

export type LoadPlan = { kind: 'worker' | 'frame'; path: string } | { kind: 'passthrough' }

const ORCA_FILES: Record<string, string> = {
  orca: './orca-runtime.mjs',
  'orca/jsx-runtime': './orca-runtime.mjs',
  'orca/jsx-dev-runtime': './orca-runtime.mjs',
  'orca/testing': './orca-testing.mjs'
}
const SOURCE_EXTENSION = /\.(?:tsx?|mts|jsx)$/i
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/i
const SCRIPT_FILE = /\.[cm]?[jt]sx?$/i
const utf8 = new TextDecoder()

const urlSuffix = (url: string): string => {
  const [base] = url.split(/[?#]/, 1)
  return url.slice(base.length)
}

export function sameDiskFile(a: string, b: string): boolean {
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

export function trackWorkerModule(url: string): void {
  if (pluginRelativePath(url) !== null) {
    workerModules.add(url)
  }
}

export function recoverWorkerImport(specifier: string, parentURL?: string): string | null {
  if (!parentURL || (!specifier.startsWith('./') && !specifier.startsWith('../'))) {
    return null
  }
  const target = new URL(specifier, parentURL)
  const found = pluginModuleCandidatePaths(target.pathname)
    .map((candidate) => Object.assign(new URL(target.href), { pathname: candidate }))
    .find((url) => pluginRelativePath(url.href) !== null && isFile(fileURLToPath(url)))
  if (!found) {
    return null
  }
  trackWorkerModule(found.href)
  return found.href
}

function resolveWorkerImport(
  specifier: string,
  context: ResolveContext,
  nextResolve: NextResolve
): MaybePromise<ResolveResult> {
  const track = (result: ResolveResult): ResolveResult => {
    trackWorkerModule(result.url)
    return result
  }
  const recover = (error: unknown): ResolveResult => {
    const found = recoverWorkerImport(specifier, context.parentURL)
    if (!found) {
      throw error
    }
    return { url: found, shortCircuit: true }
  }
  try {
    const result = nextResolve(specifier, context)
    return result instanceof Promise ? result.then(track, recover) : track(result)
  } catch (error) {
    return recover(error)
  }
}

export function planResolve(specifier: string, context: ResolveContext): ResolvePlan {
  const orcaFile = ORCA_FILES[specifier]
  if (orcaFile) {
    return { kind: 'orca', url: new URL(orcaFile, import.meta.url).href }
  }
  if (context.parentURL && workerModules.has(context.parentURL)) {
    return isOrcaSpecifier(specifier)
      ? { kind: 'worker-refuse', message: pluginWorkerOrcaImportMessage(specifier) }
      : { kind: 'worker' }
  }
  const parent = context.parentURL ? pluginRelativePath(context.parentURL) : null
  // Only a plugin's own module imports by Orca's rules; the entry point's parent is a folder.
  const from = parent !== null && SCRIPT_FILE.test(parent) ? parent : null
  const relativeImport = specifier.startsWith('.') || specifier.startsWith('/')
  // Tests may import any package Node can; plugin sources get Orca's rules, so a test fails where
  // Orca would refuse the import.
  if (from === null || specifier.startsWith('node:') || (TEST_FILE.test(from) && !relativeImport)) {
    return { kind: 'passthrough' }
  }
  const resolution = resolvePluginModuleSpecifierSync(from, specifier, (candidate) =>
    isFile(`${pluginRoot}${sep}${candidate.split(posix.sep).join(sep)}`)
  )
  if (resolution.kind === 'refuse') {
    return { kind: 'refuse', message: `${from}: ${resolution.reason}` }
  }
  if (resolution.kind === 'keep') {
    return { kind: 'passthrough' }
  }
  const [pathPart] = resolution.specifier.split(/[?#]/, 1)
  const suffix = resolution.specifier.slice(pathPart.length)
  const target = posix.join(posix.dirname(from), decodeURIComponent(pathPart))
  const url = pathToFileURL(`${pluginRoot}${sep}${target.split(posix.sep).join(sep)}`).href + suffix
  return /\.json$/i.test(target)
    ? { kind: 'rewrite', url, format: 'json' }
    : { kind: 'rewrite', url }
}

export function resolve(
  specifier: string,
  context: ResolveContext,
  nextResolve: NextResolve
): MaybePromise<ResolveResult> {
  const plan = planResolve(specifier, context)
  switch (plan.kind) {
    case 'orca':
      return { url: plan.url, shortCircuit: true }
    case 'rewrite':
      return plan.format
        ? { url: plan.url, format: plan.format, shortCircuit: true }
        : { url: plan.url, shortCircuit: true }
    case 'worker-refuse':
    case 'refuse':
      throw new Error(plan.message)
    case 'worker':
      return resolveWorkerImport(specifier, context, nextResolve)
    case 'passthrough':
      return nextResolve(specifier, context)
  }
}

export function planLoad(url: string): LoadPlan {
  const path = pluginRelativePath(url)
  if (path !== null && workerModules.has(url)) {
    // Why ESM: Orca's worker host loads `.ts` as a module whatever package.json says.
    return isPluginWorkerSourcePath(path) ? { kind: 'worker', path } : { kind: 'passthrough' }
  }
  if (path === null || !SOURCE_EXTENSION.test(path)) {
    return { kind: 'passthrough' }
  }
  return { kind: 'frame', path }
}

export function transpilePluginLoad(
  kind: 'worker' | 'frame',
  path: string,
  url: string,
  source?: string | ArrayBuffer | Uint8Array
): string {
  const text =
    source === undefined
      ? readFileSync(fileURLToPath(url), 'utf8')
      : typeof source === 'string'
        ? source
        : utf8.decode(source)
  if (kind === 'worker') {
    return transformPluginSource(path, text)
  }
  const transpiled = transpilePluginSource(path, text)
  if (!transpiled.ok) {
    throw new SyntaxError(formatPluginTranspileFailure(path, transpiled.message))
  }
  return transpiled.code
}

export function load(url: string, context: unknown, nextLoad: NextLoad): MaybePromise<LoadResult> {
  const plan = planLoad(url)
  if (plan.kind === 'passthrough') {
    return nextLoad(url, context)
  }
  return {
    format: 'module',
    source: transpilePluginLoad(plan.kind, plan.path, url),
    shortCircuit: true
  }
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
