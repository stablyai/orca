#!/usr/bin/env bun
// Shared Bun.build AOT compiler runner supporting compile.trim.remove, unshipped external stubs, and explicit tsconfig.
import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import process from 'node:process'

export const BUN_AOT_COMPILE_RUNNER = join(import.meta.dirname, 'bun-aot-compile.mjs')

/**
 * Optional or Electron/Node-only native modules never shipped with standalone Bun AOT binaries.
 * Stubbing them as MODULE_NOT_FOUND instead of passing `--external` avoids `blocked by external-import`,
 * which otherwise prevents Bun's `--trim` from removing unused runtime subsystems.
 */
export const BUN_AOT_UNSHIPPED_EXTERNALS = [
  'electron',
  'node-pty',
  '@parcel/watcher',
  'fsevents',
  'cpu-features'
]

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function matchesStubModule(specifier, stubModules) {
  return stubModules.some((mod) => specifier === mod || specifier.startsWith(`${mod}/`))
}

const STANDALONE_WORKER_THREADS_SHIM = `
import type {
  MessagePort,
  SHARE_ENV as NodeShareEnv,
  Worker as NodeWorker,
  WorkerOptions
} from 'node:worker_threads'
export type { WorkerOptions }
export const isMainThread = true
export const threadId = 0
export const threadName = ''
export const parentPort: MessagePort | null = null
export const SHARE_ENV: typeof NodeShareEnv = Symbol.for(
  'nodejs.worker_threads.SHARE_ENV'
) as never
const environmentData = new Map<unknown, unknown>()
export function getEnvironmentData(key: unknown): unknown {
  return environmentData.get(key)
}
export function setEnvironmentData(key: unknown, value: unknown): void {
  if (value === undefined) {
    environmentData.delete(key)
  } else {
    environmentData.set(key, value)
  }
}
export const Worker = function Worker(): never {
  const err = new Error('Worker threads are not bundled in this standalone Orca binary')
  Object.assign(err, { code: 'ERR_WORKER_UNSUPPORTED_IN_STANDALONE_BINARY' })
  throw err
} as unknown as typeof NodeWorker
export type Worker = NodeWorker
`

function createBunAotTrimUnblockPlugin(stubModules, { stubWorkerThreads = false } = {}) {
  const stubFilter =
    stubModules.length > 0
      ? new RegExp(`^(?:${stubModules.map(escapeRegex).join('|')})(?:/|$)`)
      : /^$/
  return {
    name: 'orca-bun-aot-trim-unblock',
    setup(build) {
      if (stubModules.length > 0) {
        build.onResolve({ filter: stubFilter }, (args) => {
          if (!matchesStubModule(args.path, stubModules)) {
            return undefined
          }
          return { path: args.path, namespace: 'orca-aot-missing-module' }
        })
        build.onResolve({ filter: /^\.\/crypto\/build\/Release\/sshcrypto\.node$/ }, (args) => ({
          path: args.path,
          namespace: 'orca-aot-missing-module'
        }))
        build.onLoad({ filter: /.*/, namespace: 'orca-aot-missing-module' }, (args) => ({
          // CommonJS export lets static ESM named/default imports bundle while still throwing MODULE_NOT_FOUND lazily.
          contents: `const err = new Error(${JSON.stringify(`Cannot find module '${args.path}'`)}); err.code = 'MODULE_NOT_FOUND'; throw err; module.exports = {};`,
          loader: 'js'
        }))
      }
      if (stubWorkerThreads) {
        // Standalone single-entry builds (CLI, daemon) bundle no worker entries and do not enable disk code loading;
        // replacing node:worker_threads avoids the worker_threads trim blocker while preserving single-thread APIs.
        build.onLoad({ filter: /[\\/]worker-threads[\\/]worker-threads-api\.ts$/ }, ({ path }) => ({
          contents: STANDALONE_WORKER_THREADS_SHIM,
          resolveDir: dirname(path),
          loader: 'ts'
        }))
      }
      // ssh2 evaluates `new Function('return 2n ** 32n')()` solely as a Node <10 BigInt feature check,
      // which otherwise blocks Bun AOT `--trim` via `eval`.
      build.onLoad(
        { filter: /[\\/]ssh2[\\/]lib[\\/]protocol[\\/]node-fs-compat\.js$/ },
        async ({ path }) => {
          const source = await readFile(path, 'utf8')
          const evalProbe = "new Function('return 2n ** 32n')()"
          if (!source.includes(evalProbe)) {
            return undefined
          }
          return {
            contents: source.replace(evalProbe, '(2n ** 32n)'),
            resolveDir: dirname(path),
            loader: 'js'
          }
        }
      )
      // yaml's CJS build calls `require('process')` only for `env` / `emitWarning`, which otherwise escapes
      // the full `process` object (`process.getBuiltinModule`, `process.dlopen`) into Bun AOT `--trim`.
      build.onLoad(
        { filter: /[\\/]yaml[\\/]dist[\\/](?:log|parse[\\/]parser|compose[\\/]composer)\.js$/ },
        async ({ path }) => {
          const source = await readFile(path, 'utf8')
          const probe = "var node_process = require('process');"
          if (!source.includes(probe)) {
            return undefined
          }
          const replacement = path.endsWith('log.js')
            ? "var node_process = { emitWarning: typeof process !== 'undefined' && typeof process.emitWarning === 'function' ? (warning) => process.emitWarning(warning) : undefined };"
            : "var node_process = { env: typeof process !== 'undefined' ? process.env : {} };"
          return {
            contents: source.replace(probe, replacement),
            resolveDir: dirname(path),
            loader: 'js'
          }
        }
      )
    }
  }
}

// Standalone Bun subsystems verified unused in both the daemon and the CLI.
// Keep low-level Bun primitives (hash, crypto-hasher, alloc-unsafe, cookie, mmap) that Bun's Node-compat shims (`ws`, `node:http`, `node:crypto`) call internally.
const SHARED_UNUSED_FEATURES = [
  'bundler',
  'test',
  'sql',
  'redis',
  's3',
  'image',
  'archive',
  'html-rewriter',
  'shell',
  'webview',
  'http3',
  'shadow-realm',
  'module-graph',
  'fs-router',
  'cron',
  'secrets',
  'markdown',
  'yaml',
  'toml',
  'json5',
  'jsonc',
  'jsonl',
  'xml',
  'diff',
  'color',
  'csrf',
  'open-in-editor',
  'dialogs',
  'macros',
  'bun-info',
  'password'
]

/** Features the standalone `orca` CLI never uses and Bun cannot drop by itself. */
export const BUN_AOT_CLI_TRIM_REMOVE = [
  ...SHARED_UNUSED_FEATURES,
  'interpreter',
  'ffi',
  'webassembly',
  'temporal',
  'inspector',
  'plugin'
]

/**
 * Features `orca-daemon-runtime` never uses and Bun cannot drop by itself.
 * Leave `intl` out: Bun drops it while unused, and a listed one ends the daemon (exit 70) on first use.
 */
export function bunAotDaemonTrimRemove(platform) {
  return [
    ...SHARED_UNUSED_FEATURES,
    'interpreter',
    'webassembly',
    'web-crypto',
    'brotli',
    'temporal',
    'inspector',
    'plugin',
    ...(platform === 'linux' ? [] : ['ffi'])
  ]
}

export function runBunAotBuild(bunExecutable, config, cwd, invoke) {
  const options = {
    cwd,
    input: JSON.stringify(config),
    stdio: ['pipe', 'inherit', 'inherit']
  }
  if (invoke) {
    return invoke(bunExecutable, [BUN_AOT_COMPILE_RUNNER], cwd, options)
  }
  return spawnSync(bunExecutable, [BUN_AOT_COMPILE_RUNNER], options)
}

if (typeof Bun !== 'undefined' && import.meta.main) {
  const { subsetMainLocales, stubUnshippedExternals, stubWorkerThreads, ...config } = JSON.parse(
    await Bun.stdin.text()
  )
  const plugins = [...(config.plugins ?? [])]
  config.define = {
    ...config.define,
    __ORCA_WORKER_THREADS_STUBBED__: stubWorkerThreads ? 'true' : 'false'
  }
  if (
    (Array.isArray(stubUnshippedExternals) && stubUnshippedExternals.length > 0) ||
    stubWorkerThreads
  ) {
    plugins.push(
      createBunAotTrimUnblockPlugin(stubUnshippedExternals ?? [], {
        stubWorkerThreads: Boolean(stubWorkerThreads)
      })
    )
  }
  if (subsetMainLocales) {
    const { createBunAotMainLocaleSubsetPlugin } = await import('./bun-aot-main-locale-subset.mjs')
    plugins.push(await createBunAotMainLocaleSubsetPlugin(process.cwd()))
  }
  if (plugins.length > 0) {
    config.plugins = plugins
  }
  const result = await Bun.build(config)
  for (const log of result.logs) {
    console.error(log)
  }
  if (!result.success) {
    process.exit(1)
  }
}
