#!/usr/bin/env bun
// Shared Bun.build AOT compiler runner supporting compile.trim.remove and explicit tsconfig.
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import process from 'node:process'

export const BUN_AOT_COMPILE_RUNNER = join(import.meta.dirname, 'bun-aot-compile.mjs')

/** Modules no desktop or server AOT binary ships. */
export const BUN_AOT_UNSHIPPED_MODULES = [
  'electron',
  'node-pty',
  '@parcel/watcher',
  'fsevents',
  'cpu-features'
]

/** Any entry in `external`, even an unused one, makes Bun keep subsystems it could trim. */
function createExternalIfImportedPlugin(names) {
  return {
    name: 'orca-external-if-imported',
    setup(build) {
      const filter = new RegExp(`^(?:${names.join('|')})(?:/|$)`)
      build.onResolve({ filter }, ({ path }) => ({ path, external: true }))
    }
  }
}

/** Stubs that fail like a missing module. The server imports some of these, so `external` would keep unused code. */
function createMissingModulePlugin(names) {
  const namespace = 'orca-missing-module'
  return {
    name: namespace,
    setup(build) {
      const filter = new RegExp(`^(?:${names.join('|')})(?:/|$)`)
      build.onResolve({ filter }, ({ path, kind, importer }) => {
        if (kind === 'require-resolve') {
          throw new Error(
            `${importer}: guard require.resolve('${path}') with __ORCA_BUN_AOT__; a stub would return a made-up path.`
          )
        }
        return { path, namespace }
      })
      build.onLoad({ filter: /.*/, namespace }, ({ path }) => ({
        contents: `throw Object.assign(new Error(${JSON.stringify(`Cannot find module '${path}'`)}), { code: 'MODULE_NOT_FOUND' }); module.exports = {}`,
        loader: 'js'
      }))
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
  const { subsetMainLocales, externalIfImported, missingModules, ...config } = JSON.parse(
    await Bun.stdin.text()
  )
  if (externalIfImported) {
    config.plugins = [createExternalIfImportedPlugin(externalIfImported)]
  }
  if (missingModules) {
    config.plugins = [...(config.plugins ?? []), createMissingModulePlugin(missingModules)]
  }
  if (subsetMainLocales) {
    const { createBunAotMainLocaleSubsetPlugin } = await import('./bun-aot-main-locale-subset.mjs')
    config.plugins = [
      ...(config.plugins ?? []),
      await createBunAotMainLocaleSubsetPlugin(process.cwd())
    ]
  }
  const result = await Bun.build(config)
  for (const log of result.logs) {
    console.error(log)
  }
  if (!result.success) {
    process.exit(1)
  }
}
