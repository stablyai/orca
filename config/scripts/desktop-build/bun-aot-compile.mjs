#!/usr/bin/env bun
// Shared Bun.build AOT compiler runner supporting compile.trim.remove and explicit tsconfig.
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import process from 'node:process'

export const BUN_AOT_COMPILE_RUNNER = join(import.meta.dirname, 'bun-aot-compile.mjs')

// Standalone Bun subsystems verified unused across every Orca Bun AOT runtime.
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
  'password',
  'temporal',
  'profiler'
]

// Node APIs that plugins, scripts and format-on-save reach at run time: path.matchesGlob, Temporal, URLPattern, CPU profiles.
const DISK_CODE_FEATURES = new Set(['glob', 'temporal', 'url-pattern', 'profiler'])

/** macOS keeps Bun's automatic trim: each removed feature splits __TEXT further, and every launch pays for it. */
export function bunAotTrim(platform, remove) {
  return platform === 'darwin' ? true : { remove }
}

/** Verified-unused features for `orca-runtime` and `orcad` (keeps interpreter, plugin, inspector, sqlite, intl, webassembly, node-vm, http2, temporal, profiler). */
export function bunAotRuntimeTrimRemove(platform) {
  const unused = SHARED_UNUSED_FEATURES.filter((name) => !DISK_CODE_FEATURES.has(name))
  return platform === 'linux' ? unused : [...unused, 'ffi']
}

/** Verified-unused features for standalone `orca` CLI (no eval/plugins/FFI/inspector/WASM/HTTP2/Segmenter). */
export const BUN_AOT_CLI_TRIM_REMOVE = [
  ...SHARED_UNUSED_FEATURES,
  'interpreter',
  'ffi',
  'webassembly',
  'http2',
  'udp',
  'node-vm',
  'inspector',
  'plugin',
  'intl-segmenter'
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
    'inspector',
    'plugin',
    'execve',
    'process-report',
    ...(platform === 'linux' ? [] : ['ffi'])
  ]
}

/** CLI args for non-AOT cross-compile and `--record-order` `orcad` builds. */
export function buildOrcadCliBunArgs({
  entryPoint,
  define,
  external,
  typedSourceArgs,
  enableAot,
  allowAotCodeFromDisk,
  enableTrim,
  keepFunctionSource,
  effectiveBunTarget
}) {
  return [
    'build',
    entryPoint,
    '--compile',
    '--minify',
    '--no-compile-autoload-dotenv',
    '--no-compile-autoload-bunfig',
    ...Object.entries(define).flatMap(([name, value]) => ['--define', `${name}=${value}`]),
    ...(enableAot
      ? [
          '--aot',
          ...typedSourceArgs,
          ...(allowAotCodeFromDisk ? ['--aot-allow-code-from-disk'] : []),
          ...(enableTrim ? ['--trim'] : []),
          ...(!keepFunctionSource ? ['--no-compile-function-source'] : [])
        ]
      : []),
    ...(!enableAot && effectiveBunTarget ? [`--target=${effectiveBunTarget}`] : []),
    ...external.flatMap((mod) => ['--external', mod])
  ]
}

/** Compile the standalone `orcad` binary using Bun AOT (with trim) or cross-target CLI compile. */
export function compileOrcadBinary({
  bunExecutable,
  root,
  entryPoint,
  outfile,
  tsconfig,
  define,
  external,
  targetPlatform,
  enableAot,
  allowAotCodeFromDisk,
  aotOrderPath,
  enableTrim,
  keepFunctionSource,
  baseBunArgs
}) {
  if (enableAot) {
    return runBunAotBuild(
      bunExecutable,
      {
        entrypoints: [entryPoint],
        minify: true,
        conditions: ['orca-source'],
        tsconfig,
        define,
        external,
        compile: {
          outfile,
          aot: true,
          ...(allowAotCodeFromDisk ? { aotAllowCodeFromDisk: true } : {}),
          ...(aotOrderPath ? { aotOrder: aotOrderPath } : {}),
          ...(enableTrim
            ? { trim: bunAotTrim(targetPlatform, bunAotRuntimeTrimRemove(targetPlatform)) }
            : {}),
          ...(!keepFunctionSource ? { functionSource: false } : {}),
          autoloadDotenv: false,
          autoloadBunfig: false
        }
      },
      root
    )
  }
  return spawnSync(bunExecutable, [...baseBunArgs, '--outfile', outfile], {
    cwd: root,
    stdio: 'inherit'
  })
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
