#!/usr/bin/env bun
// Shared Bun.build AOT compiler runner supporting compile.trim.remove and explicit tsconfig.
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import process from 'node:process'

export const BUN_AOT_COMPILE_RUNNER = join(import.meta.dirname, 'bun-aot-compile.mjs')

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

/**
 * Trims a program that never loads code from disk. `orca-runtime` and `orcad` host plugins, so they never take a list.
 * macOS keeps Bun's automatic trim: each removed feature splits __TEXT further, and every launch pays for it.
 */
export function bunAotTrim(platform, remove) {
  return platform === 'darwin' ? true : { remove }
}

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
    stdio: ['pipe', 'inherit', 'inherit'],
    timeout: 300_000
  }
  if (invoke) {
    return invoke(bunExecutable, [BUN_AOT_COMPILE_RUNNER], cwd, options)
  }
  return spawnSync(bunExecutable, [BUN_AOT_COMPILE_RUNNER], options)
}

if (typeof Bun !== 'undefined' && import.meta.main) {
  const { subsetMainLocales, ...config } = JSON.parse(await Bun.stdin.text())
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
