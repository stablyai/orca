import { readFileSync, realpathSync, statSync } from 'node:fs'
import * as nodeModule from 'node:module'
import type { LoadHookSync, ResolveHookSync } from 'node:module'
import { relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isPluginWorkerSourcePath } from '#shared/plugins/frames/plugin-frame-source-modules'
import { errorMessage } from '#shared/errors/error-message'
import { pluginModuleCandidatePaths } from '../../source-loading/plugin-module-candidate-paths'
import type { transformPluginSource as TransformPluginSource } from '../../source-loading/plugin-source-sucrase-transform'
import { isOrcaSpecifier, pluginWorkerOrcaImportMessage } from './plugin-worker-orca-import'

// Plain-Node entry code: runs in the plugin host process, so no Electron imports.

const NOT_FOUND_CODES: ReadonlySet<unknown> = new Set([
  'ERR_MODULE_NOT_FOUND',
  'MODULE_NOT_FOUND',
  'ERR_UNSUPPORTED_DIR_IMPORT'
])

export type PluginWorkerSourceHooks = { resolve: ResolveHookSync; load: LoadHookSync }

const isRelativeSpecifier = (specifier: string): boolean =>
  specifier.startsWith('./') || specifier.startsWith('../')

function errorCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
}

function isFile(url: URL): boolean {
  try {
    return statSync(fileURLToPath(url)).isFile()
  } catch {
    return false
  }
}

/**
 * Node resolution and loading for one plugin's worker, plus what frames already get: `.ts`/`.mts`
 * transpiled with sucrase and TypeScript-style relative imports (`./util`, `./util.js` for
 * `util.ts`). Only files under `pluginRoot` are affected; everything Node resolves on its own
 * (builtins, packages, exact paths) resolves exactly as it does for a JavaScript worker.
 */
export function createPluginWorkerSourceHooks(
  pluginRoot: string,
  transformPluginSource: typeof TransformPluginSource
): PluginWorkerSourceHooks {
  // Why both: Node's resolver reports real paths, and a root may sit behind a symlink (macOS /var).
  const roots = [...new Set([resolve(pluginRoot), realpathOrSelf(resolve(pluginRoot))])]
  const rootOf = (path: string): string | undefined =>
    roots.find((root) => path === root || path.startsWith(root + sep))
  const fileUrlInsideRoot = (url: string | undefined): string | null => {
    if (!url?.startsWith('file:')) {
      return null
    }
    const path = fileURLToPath(url)
    return rootOf(path) === undefined ? null : path
  }

  const resolveHook: ResolveHookSync = (specifier, context, nextResolve) => {
    const parentURL = context.parentURL
    if (parentURL === undefined || fileUrlInsideRoot(parentURL) === null) {
      return nextResolve(specifier, context)
    }
    try {
      return nextResolve(specifier, context)
    } catch (error) {
      if (isOrcaSpecifier(specifier)) {
        throw new Error(pluginWorkerOrcaImportMessage(specifier), { cause: error })
      }
      if (!isRelativeSpecifier(specifier) || !NOT_FOUND_CODES.has(errorCode(error))) {
        throw error
      }
      const target = new URL(specifier, parentURL)
      // Encoded pathnames are `/`-separated on every platform, and extensions are plain ASCII.
      for (const candidate of pluginModuleCandidatePaths(target.pathname)) {
        const url = new URL(target.href)
        url.pathname = candidate
        if (fileUrlInsideRoot(url.href) !== null && isFile(url)) {
          return { url: url.href, shortCircuit: true }
        }
      }
      throw error
    }
  }

  const loadHook: LoadHookSync = (url, context, nextLoad) => {
    const path = fileUrlInsideRoot(url)
    // Why no .tsx: a worker has no DOM, so JSX is left to Node, which refuses it.
    if (path === null || !isPluginWorkerSourcePath(path)) {
      return nextLoad(url, context)
    }
    // Why read here: these are the bytes on disk the reviewed-content hash covered, never a cache.
    const source = readFileSync(path, 'utf8')
    const relativePath = relative(rootOf(path) ?? '', path)
      .split(sep)
      .join('/')
    try {
      // Why always ESM: frames treat `.ts` as a module too, whatever package.json says.
      return {
        format: 'module',
        source: transformPluginSource(relativePath, source),
        shortCircuit: true
      }
    } catch (error) {
      const message = errorMessage(error)
      throw new Error(`cannot transpile ${relativePath}: ${message}`, { cause: error })
    }
  }

  return { resolve: resolveHook, load: loadHook }
}

function realpathOrSelf(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

type BunPluginApi = {
  plugin(definition: {
    name: string
    setup(build: {
      onResolve(options: { filter: RegExp }, callback: (args: { path: string }) => unknown): void
      onLoad(options: { filter: RegExp }, callback: (args: { path: string }) => unknown): void
    }): void
  }): void
}

declare const __ORCA_BUN_AOT__: boolean | undefined
declare const Bun: { plugin?: BunPluginApi['plugin'] } | undefined

function getBunPluginApi(): BunPluginApi | null {
  // oxlint-disable-next-line unicorn/no-typeof-undefined -- Bun is an optional runtime global; direct access avoids tainting globalThis for Bun AOT --trim.
  if (typeof Bun !== 'undefined' && typeof Bun.plugin === 'function') {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Verified Bun.plugin is a function at runtime.
    return Bun as BunPluginApi
  }
  return null
}

/** Installs the hooks for this host process's one plugin; stack traces map back to `.ts` lines. */
export async function registerPluginWorkerSourceHooks(pluginRoot: string): Promise<void> {
  if (typeof nodeModule.setSourceMapsSupport === 'function') {
    nodeModule.setSourceMapsSupport(true)
  }
  if (
    !(typeof __ORCA_BUN_AOT__ === 'boolean' && __ORCA_BUN_AOT__) &&
    typeof nodeModule.registerHooks === 'function'
  ) {
    // Bun transpiles TypeScript itself, so only Node hosts load sucrase.
    const { transformPluginSource } =
      await import('../../source-loading/plugin-source-sucrase-transform')
    nodeModule.registerHooks(createPluginWorkerSourceHooks(pluginRoot, transformPluginSource))
    return
  }
  const bunApi = getBunPluginApi()
  if (!bunApi) {
    return
  }
  bunApi.plugin({
    name: 'orca-plugin-worker-source-hooks',
    setup(build) {
      build.onResolve({ filter: /^orca(\/|$)/ }, (args) => {
        throw new Error(pluginWorkerOrcaImportMessage(args.path))
      })
      build.onLoad({ filter: /\.tsx$/ }, (args) => {
        const error: NodeJS.ErrnoException = new Error(
          `Unknown file extension ".tsx" for ${args.path}`
        )
        error.code = 'ERR_UNKNOWN_FILE_EXTENSION'
        throw error
      })
    }
  })
}
