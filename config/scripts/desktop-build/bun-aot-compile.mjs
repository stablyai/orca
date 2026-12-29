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
  'terminal',
  'cron',
  'secrets',
  'markdown',
  'yaml',
  'toml',
  'json5',
  'jsonc',
  'jsonl',
  'xml',
  'glob',
  'semver',
  'diff',
  'color',
  'csrf',
  'url-pattern',
  'open-in-editor',
  'dialogs',
  'reload',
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

/** Verified-unused features for standalone `orca` CLI (no eval/plugins/FFI/inspector/WASM/HTTP2). */
export const BUN_AOT_CLI_TRIM_REMOVE = [
  ...SHARED_UNUSED_FEATURES,
  'interpreter',
  'ffi',
  'webassembly',
  'http2',
  'udp',
  'node-vm',
  'inspector',
  'profiler',
  'plugin'
]

/** Verified-unused features for `orca-daemon-runtime` (local socket terminal daemon only; no HTTP/TLS/SQLite/Intl/eval). */
export function bunAotDaemonTrimRemove(platform) {
  return [
    ...SHARED_UNUSED_FEATURES,
    'interpreter',
    'sqlite',
    'webassembly',
    'fetch',
    'serve',
    'http2',
    'bundled-root-certs',
    'websocket',
    'udp',
    'node-vm',
    'web-crypto',
    'brotli',
    'intl',
    'intl-segmenter',
    'temporal',
    'inspector',
    'profiler',
    'plugin',
    'execve',
    'process-report',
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
  const config = JSON.parse(await Bun.stdin.text())
  const result = await Bun.build(config)
  for (const log of result.logs) {
    console.error(log)
  }
  if (!result.success) {
    process.exit(1)
  }
}
