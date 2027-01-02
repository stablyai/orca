import { markdownParserAliases } from './config/build-plugins/markdown-parser-exports'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { defineConfig, type UserConfig } from 'electron-vite'
import { Features } from 'lightningcss'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { createInheritedOrcaIdentityFirstGuardPlugin } from './config/build-plugins/inherited-orca-identity-banner'
import { createMainCjsEntryShimPlugin } from './config/build-plugins/main-cjs-entry-shim'
import { createMainCjsStaticExportsPlugin } from './config/build-plugins/main-cjs-static-exports'
import { createMainChunkBudgetGuardPlugin } from './config/build-plugins/main-chunk-budget-guard'
import { createMainChunkGrouping } from './config/build-plugins/main-chunk-groups'
import { createMainEntryPostBanner } from './config/build-plugins/main-entry-post-banner'
import { createDarkBuildMarkerPlugin } from './config/build-plugins/dark-build-marker'
import {
  createSandboxedScriptBundlesPlugin,
  ONE_BYTE_UNMINIFIED_OUTPUT
} from './config/build-plugins/sandboxed-script-bundles'
import { createMainLocaleSubsetPlugin } from './config/build-plugins/main-locale-subset'
import { createMainEnglishSourceGuardPlugin } from './config/build-plugins/main-english-source-guard'
import { createSucraseUnusedTransformersPlugin } from './config/build-plugins/sucrase-unused-transformers'
import { createKatexWoff2OnlyPlugin } from './config/build-plugins/katex-woff2-only'
import { createRendererChunkGrouping } from './config/build-plugins/renderer-chunk-groups'
import { createRendererCssSupportedFallbacksPlugin } from './config/build-plugins/renderer-css-supported-fallbacks'
import { createRendererOneByteOutputPlugin } from './config/build-plugins/renderer-one-byte-output'
import { createMinifyLocaleJsonPlugin } from './config/build-plugins/minify-locale-json'
import { createPdfjsViewerAssetsPlugin } from './config/build-plugins/pdfjs-viewer-assets'
import { createInlinedWasmAssetsPlugin } from './config/build-plugins/inlined-wasm-assets'
import { createPierreHighlightsCoreAliasPlugin } from './config/build-plugins/pierre-highlights-core-alias'
import { createPierreDiffsShikiStubPlugin } from './config/build-plugins/pierre-diffs-shiki-stub'
import { createProcessHostDevRebuildPlugin } from './config/build-plugins/process-host-dev-rebuild'
import { createXtermDevRebuildPlugin } from './config/build-plugins/xterm-dev-rebuild'
import { createViteCacheRetentionPlugin } from './config/build-plugins/vite-cache-retention'
import { MAIN_BUILD_ENTRY_POINTS } from './config/build-plugins/main-build-entry-points'
import { createPlainNodeEntryGuardPlugin } from './config/build-plugins/plain-node-entry-guard'
import { createDevServeConfig } from './config/build-plugins/dev-serve-config'
import {
  ignoreIneffectiveDynamicImport,
  RENDERER_CHUNK_SIZE_WARNING_LIMIT_KB
} from './config/build-plugins/rollup-warning-filter'
import { reactPluginOptions } from './config/build-plugins/react-compiler'
import { BUNDLED_MAIN_DEPENDENCIES } from './config/build-plugins/bundled-main-dependencies'
import { resolveBuildSourceCommit } from './config/scripts/build-identity/build-source-commit.mjs'

// Official CI alone injects ORCA_BUILD_IDENTITY (stable|rc) and ORCA_POSTHOG_WRITE_KEY secrets; other builds substitute literal null.
// Compile-time substitution gates telemetry at module load without runtime env fallback; declarations live in src/types/build-constants.d.ts.
const orcaBuildIdentity = process.env.ORCA_BUILD_IDENTITY
const ORCA_BUILD_IDENTITY_LITERAL =
  orcaBuildIdentity === 'stable' || orcaBuildIdentity === 'rc'
    ? JSON.stringify(orcaBuildIdentity)
    : 'null'
const orcaPostHogWriteKey = process.env.ORCA_POSTHOG_WRITE_KEY
const ORCA_POSTHOG_WRITE_KEY_LITERAL =
  typeof orcaPostHogWriteKey === 'string' && orcaPostHogWriteKey.length > 0
    ? JSON.stringify(orcaPostHogWriteKey)
    : 'null'
const orcaDiagnosticsTokenUrl = process.env.ORCA_DIAGNOSTICS_TOKEN_URL
const ORCA_DIAGNOSTICS_TOKEN_URL_LITERAL =
  typeof orcaDiagnosticsTokenUrl === 'string' && orcaDiagnosticsTokenUrl.length > 0
    ? JSON.stringify(orcaDiagnosticsTokenUrl)
    : 'null'

const DARK_BUILD_DEFINES: Record<string, string> = createRequire(import.meta.url)(
  './config/dark-build-switches.cjs'
).darkBuildDefines()

// Pin official skill installs to the bundled commit on every channel; main installs, renderer prints the command.
const ORCA_BUILD_COMMIT_LITERAL = JSON.stringify(resolveBuildSourceCommit())

function createStartupDiagnosticsBanner(chunkName: string): string {
  return `
;(() => {
  const env = typeof process !== 'undefined' ? process.env : undefined
  const mode = env?.ORCA_STARTUP_DIAGNOSTICS
  if (mode !== '1' && mode !== 'trace') {
    return
  }
  const safeJson = (value) => {
    try {
      return JSON.stringify(value)
    } catch {
      return '"<unserializable>"'
    }
  }
  let diagnosticFileDescriptor
  let closeSync, openSync, writeSync
  try {
    const fs = require('node:fs')
    closeSync = fs.closeSync
    openSync = fs.openSync
    writeSync = fs.writeSync
  } catch {
    closeSync = undefined
    openSync = undefined
    writeSync = undefined
  }
  const diagnosticFile = env?.ORCA_STARTUP_DIAGNOSTICS_FILE
  if (typeof diagnosticFile === 'string' && diagnosticFile.length > 0 && typeof openSync === 'function') {
    try {
      diagnosticFileDescriptor = openSync(diagnosticFile, 'a', 0o600)
    } catch {
      diagnosticFileDescriptor = undefined
    }
  }
  const writeLine = (message) => {
    try {
      const line = message.endsWith('\\n') ? message : message + '\\n'
      if (typeof writeSync === 'function') {
        writeSync(2, line)
        if (typeof diagnosticFileDescriptor === 'number') {
          writeSync(diagnosticFileDescriptor, line)
        }
      }
    } catch {
      // Diagnostics must never affect startup.
    }
  }
  const chunkName = ${JSON.stringify(chunkName)}
  writeLine('[bootstrap] bundle-enter chunk=' + safeJson(chunkName) + ' pid=' + process.pid + ' ppid=' + process.ppid + ' execPath=' + safeJson(process.execPath) + ' argv=' + safeJson(process.argv) + ' electronRunAsNode=' + safeJson(env?.ELECTRON_RUN_AS_NODE ?? null))
  if (!globalThis.__ORCA_BOOTSTRAP_EXIT_LOG_INSTALLED__) {
    globalThis.__ORCA_BOOTSTRAP_EXIT_LOG_INSTALLED__ = true
    process.once('exit', (code) => {
      writeLine('[bootstrap] process-exit code=' + code)
      if (typeof closeSync === 'function' && typeof diagnosticFileDescriptor === 'number') {
        try {
          closeSync(diagnosticFileDescriptor)
        } catch {
          // Diagnostics must never affect shutdown.
        }
      }
    })
    process.on('uncaughtExceptionMonitor', (error, origin) => {
      const message = error && typeof error === 'object' && 'stack' in error ? error.stack : error
      writeLine('[bootstrap] uncaught-exception origin=' + safeJson(origin) + ' error=' + safeJson(String(message)))
    })
    process.on('unhandledRejection', (reason) => {
      const message = reason && typeof reason === 'object' && 'stack' in reason ? reason.stack : reason
      writeLine('[bootstrap] unhandled-rejection error=' + safeJson(String(message)))
    })
  }
  if (mode === 'trace' && !globalThis.__ORCA_BOOTSTRAP_REQUIRE_TRACE_INSTALLED__) {
    globalThis.__ORCA_BOOTSTRAP_REQUIRE_TRACE_INSTALLED__ = true
    try {
      const Module = require('node:module')
      const originalLoad = Module._load
      const parsedTraceLimit = Number(env?.ORCA_STARTUP_DIAGNOSTICS_TRACE_LIMIT ?? 20000)
      const traceLimit = Number.isFinite(parsedTraceLimit) && parsedTraceLimit > 0 ? parsedTraceLimit : 20000
      let traceLineCount = 0
      let traceLimitReported = false
      const writeTraceLine = (message) => {
        if (traceLineCount >= traceLimit) {
          if (!traceLimitReported) {
            traceLimitReported = true
            writeLine('[bootstrap] require-trace-limit-reached limit=' + safeJson(traceLimit))
          }
          return
        }
        traceLineCount += 1
        writeLine(message)
      }
      Module._load = function (request, parent, isMain) {
        const parentName = parent && parent.filename ? parent.filename : null
        writeTraceLine('[bootstrap] require-start request=' + safeJson(request) + ' parent=' + safeJson(parentName) + ' isMain=' + safeJson(Boolean(isMain)))
        try {
          const result = Reflect.apply(originalLoad, this, arguments)
          writeTraceLine('[bootstrap] require-ok request=' + safeJson(request))
          return result
        } catch (error) {
          const message = error && typeof error === 'object' && 'stack' in error ? error.stack : error
          writeTraceLine('[bootstrap] require-error request=' + safeJson(request) + ' error=' + safeJson(String(message)))
          throw error
        }
      }
    } catch (error) {
      writeLine('[bootstrap] require-trace-install-error error=' + safeJson(String(error)))
    }
  }
})();
`
}

// Dev-only unminified main bundle exposes function names in V8 profiles; releases and pnpm build never read this flag.
const MAIN_MINIFY: 'oxc' | false = process.env.ORCA_UNMINIFIED_MAIN === '1' ? false : 'oxc'
const mainChunkGrouping = createMainChunkGrouping()
const rendererChunkGrouping = createRendererChunkGrouping()

export const electronViteConfig: UserConfig = {
  main: {
    // A Vite `pre` plugin: Rollup-level plugins only see ids Vite's resolver leaves unresolved.
    plugins: [createSucraseUnusedTransformersPlugin()],
    build: {
      // Use Rolldown’s in-process oxc minifier; esbuild mode depends on an undeclared hoisted package.
      minify: MAIN_MINIFY,
      // Hidden maps omit sourceMappingURL because packaging strips them; release CI uploads maps for crash decoding.
      sourcemap: 'hidden',
      // Local builds and PR fixtures skip hidden maps unless opted in; official releases always retain them.
      ...(orcaBuildIdentity !== 'stable' &&
      orcaBuildIdentity !== 'rc' &&
      process.env.ORCA_MAIN_SOURCEMAPS !== '1'
        ? { sourcemap: false }
        : {}),
      // Forked daemon-entry.js must be unpacked; its Node resolver cannot reach app.asar, and startup-critical JS must survive partial Windows resource copies.
      externalizeDeps: {
        exclude: [...BUNDLED_MAIN_DEPENDENCIES]
      },
      rollupOptions: {
        input: MAIN_BUILD_ENTRY_POINTS,
        onwarn: ignoreIneffectiveDynamicImport,
        // CLI builds replace exported entries; keep their internals separate without moving startup paths.
        preserveEntrySignatures: 'exports-only',
        // Electron and sidecar launchers require stable CommonJS paths despite Rolldown’s SSR ESM default.
        output: {
          // V8 stores a whole script as UTF-16 when any char is above U+00FF; escaping keeps sources one-byte (half the memory).
          charset: 'ascii',
          format: 'cjs',
          entryFileNames: '[name].js',
          chunkFileNames: mainChunkGrouping.chunkFileNames,
          codeSplitting: mainChunkGrouping.codeSplitting,
          postBanner: (chunk) => createMainEntryPostBanner(chunk, createStartupDiagnosticsBanner)
        },
        plugins: [
          mainChunkGrouping.plugin,
          createMainChunkBudgetGuardPlugin(),
          createPlainNodeEntryGuardPlugin(),
          createInheritedOrcaIdentityFirstGuardPlugin(),
          createMainCjsEntryShimPlugin(),
          createMainCjsStaticExportsPlugin(),
          createProcessHostDevRebuildPlugin(),
          createDarkBuildMarkerPlugin(),
          createSandboxedScriptBundlesPlugin(),
          createMainLocaleSubsetPlugin(),
          createMainEnglishSourceGuardPlugin()
        ]
      }
    },
    define: {
      ORCA_BUILD_IDENTITY: ORCA_BUILD_IDENTITY_LITERAL,
      ORCA_POSTHOG_WRITE_KEY: ORCA_POSTHOG_WRITE_KEY_LITERAL,
      ORCA_DIAGNOSTICS_TOKEN_URL: ORCA_DIAGNOSTICS_TOKEN_URL_LITERAL,
      ORCA_BUILD_COMMIT: ORCA_BUILD_COMMIT_LITERAL,
      // The worker image and oci:// pool chart a release pipeline built with this version; empty otherwise.
      ORCA_DEFAULT_WORKER_IMAGE: JSON.stringify(process.env.ORCA_DEFAULT_WORKER_IMAGE ?? ''),
      ORCA_DEFAULT_WORKER_CHART: JSON.stringify(process.env.ORCA_DEFAULT_WORKER_CHART ?? ''),
      ...DARK_BUILD_DEFINES
    },
    resolve: {
      // Cloud contracts can resolve Zod from a separate install; bundle only the root copy.
      dedupe: ['zod'],
      // @xterm/headless declares exports:null; point Vite directly at its published CJS main to permit inlining.
      alias: {
        '@xterm/headless': resolve('node_modules/@xterm/headless/lib-headless/xterm-headless.js'),
        '@xterm/addon-serialize': resolve(
          'node_modules/@xterm/addon-serialize/lib/addon-serialize.js'
        )
      }
    }
  },
  preload: {
    define: DARK_BUILD_DEFINES,
    build: {
      minify: MAIN_MINIFY,
      externalizeDeps: false,
      rollupOptions: { output: ONE_BYTE_UNMINIFIED_OUTPUT }
    }
  },
  renderer: {
    // Lowering :dir() to :lang() breaks direction set by markup in Markdown previews.
    css: { lightningcss: { exclude: Features.DirSelector } },
    // Shared node_modules installs must not share dependency optimization state across worktrees.
    cacheDir: resolve('.cache/vite/renderer'),
    define: {
      ORCA_BUILD_COMMIT: ORCA_BUILD_COMMIT_LITERAL,
      ...DARK_BUILD_DEFINES
    },
    resolve: {
      alias: {
        ...markdownParserAliases,
        '@renderer': resolve('src/renderer/src'),
        '@': resolve('src/renderer/src')
      }
    },
    plugins: [
      react(reactPluginOptions()),
      rendererChunkGrouping.plugin,
      tailwindcss(),
      createRendererCssSupportedFallbacksPlugin(),
      createRendererOneByteOutputPlugin(),
      createKatexWoff2OnlyPlugin(),
      createMinifyLocaleJsonPlugin(),
      createPdfjsViewerAssetsPlugin(),
      // The 6.5 KB emitter stays inlined: a .wasm loader needs a top-level await, which splits every renderer chunk.
      createInlinedWasmAssetsPlugin({ keepInlined: ['pierre-highlights-emitter'] }),
      createPierreHighlightsCoreAliasPlugin(),
      createPierreDiffsShikiStubPlugin(),
      createXtermDevRebuildPlugin(),
      createViteCacheRetentionPlugin()
    ],
    worker: {
      format: 'es',
      plugins: () => [createInlinedWasmAssetsPlugin(), createPierreDiffsShikiStubPlugin()],
      rollupOptions: {
        output: { charset: 'ascii' }
      }
    },
    build: {
      manifest: true,
      reportCompressedSize: false,
      chunkSizeWarningLimit: RENDERER_CHUNK_SIZE_WARNING_LIMIT_KB,
      modulePreload: { polyfill: true },
      minify: 'oxc',
      target: 'es2022',
      // Match Tailwind CSS v4's browser floor so Lightning CSS minify does not re-emit lab() fallbacks.
      cssTarget: ['chrome111', 'safari16.4', 'firefox128'],
      // Give pop-out dashboard its own HTML/React root with shared preload API; retain index or overriding input drops electron-vite’s default entry.
      rollupOptions: {
        // Shared chunks must not import HTML entries that mount another React root.
        preserveEntrySignatures: 'strict',
        onwarn: ignoreIneffectiveDynamicImport,
        output: {
          charset: 'ascii',
          codeSplitting: { groups: rendererChunkGrouping.groups }
        },
        input: {
          index: resolve('src/renderer/index.html'),
          'pet-window': resolve('src/renderer/pet-window.html'),
          popout: resolve('src/renderer/popout.html'),
          space: resolve('src/renderer/space.html'),
          web: resolve('src/renderer/web-index.html')
        }
      }
    }
  }
}

export default defineConfig(({ command }) =>
  command === 'serve' ? createDevServeConfig(electronViteConfig) : electronViteConfig
)
