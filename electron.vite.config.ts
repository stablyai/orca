import { markdownParserAliases } from './config/build-plugins/markdown-parser-exports'
import { resolve } from 'node:path'
import { defineConfig, type UserConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { createInheritedTopoIdentityFirstGuardPlugin } from './config/build-plugins/inherited-topo-identity-banner'
import { createMainCjsEntryShimPlugin } from './config/build-plugins/main-cjs-entry-shim'
import { createMainChunkBudgetGuardPlugin } from './config/build-plugins/main-chunk-budget-guard'
import { createMainChunkGrouping } from './config/build-plugins/main-chunk-groups'
import { createMainEntryPostBanner } from './config/build-plugins/main-entry-post-banner'
import { createLayoutOwnerBannerGuardPlugin } from './config/build-plugins/layout-owner-banner'
import {
  createDarkBuildMarkerPlugin,
  darkBuildDefinesWithFold,
  layoutOwnerSwitchFoldPlugins
} from './config/build-plugins/layout-owner-switch-fold'
import {
  createSandboxedScriptBundlesPlugin,
  ONE_BYTE_UNMINIFIED_OUTPUT
} from './config/build-plugins/sandboxed-script-bundles'
import { createMainLocaleSubsetPlugin } from './config/build-plugins/main-locale-subset'
import { createMainEnglishSourceGuardPlugin } from './config/build-plugins/main-english-source-guard'
import { createSucraseUnusedTransformersPlugin } from './config/build-plugins/sucrase-unused-transformers'
import { createKatexWoff2OnlyPlugin } from './config/build-plugins/katex-woff2-only'
import { createMinifyLocaleJsonPlugin } from './config/build-plugins/minify-locale-json'
import { createPdfjsViewerAssetsPlugin } from './config/build-plugins/pdfjs-viewer-assets'
import { createInlinedWasmAssetsPlugin } from './config/build-plugins/inlined-wasm-assets'
import { createPierreHighlightsCoreAliasPlugin } from './config/build-plugins/pierre-highlights-core-alias'
import { createPierreDiffsShikiStubPlugin } from './config/build-plugins/pierre-diffs-shiki-stub'
import { createProcessHostDevRebuildPlugin } from './config/build-plugins/process-host-dev-rebuild'
import { createViteCacheRetentionPlugin } from './config/build-plugins/vite-cache-retention'
import { MAIN_BUILD_ENTRY_POINTS } from './config/build-plugins/main-build-entry-points'
import { createPlainNodeEntryGuardPlugin } from './config/build-plugins/plain-node-entry-guard'
import { createDevServeConfig } from './config/build-plugins/dev-serve-config'
import { bakedServiceUrlDefines } from './config/build-plugins/baked-service-url-defines'
import {
  ignoreIneffectiveDynamicImport,
  RENDERER_CHUNK_SIZE_WARNING_LIMIT_KB
} from './config/build-plugins/rollup-warning-filter'
import { reactPluginOptions } from './config/build-plugins/react-compiler'
import { BUNDLED_MAIN_DEPENDENCIES } from './config/build-plugins/bundled-main-dependencies'
import { resolveBuildSourceCommit } from './config/scripts/build-identity/build-source-commit.mjs'

// Official CI alone injects TOPO_BUILD_IDENTITY (stable|rc) and TOPO_POSTHOG_WRITE_KEY secrets; other builds substitute literal null.
// Compile-time substitution gates telemetry at module load without runtime env fallback; declarations live in src/types/build-constants.d.ts.
const topoBuildIdentity = process.env.TOPO_BUILD_IDENTITY
const TOPO_BUILD_IDENTITY_LITERAL =
  topoBuildIdentity === 'stable' || topoBuildIdentity === 'rc'
    ? JSON.stringify(topoBuildIdentity)
    : 'null'
const topoPostHogWriteKey = process.env.TOPO_POSTHOG_WRITE_KEY
const TOPO_POSTHOG_WRITE_KEY_LITERAL =
  typeof topoPostHogWriteKey === 'string' && topoPostHogWriteKey.length > 0
    ? JSON.stringify(topoPostHogWriteKey)
    : 'null'
const topoDiagnosticsTokenUrl = process.env.TOPO_DIAGNOSTICS_TOKEN_URL
const TOPO_DIAGNOSTICS_TOKEN_URL_LITERAL =
  typeof topoDiagnosticsTokenUrl === 'string' && topoDiagnosticsTokenUrl.length > 0
    ? JSON.stringify(topoDiagnosticsTokenUrl)
    : 'null'
const DARK_BUILD_DEFINES = darkBuildDefinesWithFold()
const LAYOUT_OWNER_FOLD_PLUGINS = layoutOwnerSwitchFoldPlugins()

// Pin official skill installs to the bundled commit on every channel; main installs, renderer prints the command.
const TOPO_BUILD_COMMIT_LITERAL = JSON.stringify(resolveBuildSourceCommit())

function createStartupDiagnosticsBanner(chunkName: string): string {
  return `
;(() => {
  const env = typeof process !== 'undefined' ? process.env : undefined
  const mode = env?.TOPO_STARTUP_DIAGNOSTICS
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
  const diagnosticFile = env?.TOPO_STARTUP_DIAGNOSTICS_FILE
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
  if (!globalThis.__TOPO_BOOTSTRAP_EXIT_LOG_INSTALLED__) {
    globalThis.__TOPO_BOOTSTRAP_EXIT_LOG_INSTALLED__ = true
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
  if (mode === 'trace' && !globalThis.__TOPO_BOOTSTRAP_REQUIRE_TRACE_INSTALLED__) {
    globalThis.__TOPO_BOOTSTRAP_REQUIRE_TRACE_INSTALLED__ = true
    try {
      const Module = require('node:module')
      const originalLoad = Module._load
      const parsedTraceLimit = Number(env?.TOPO_STARTUP_DIAGNOSTICS_TRACE_LIMIT ?? 20000)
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
const MAIN_MINIFY: 'oxc' | false = process.env.TOPO_UNMINIFIED_MAIN === '1' ? false : 'oxc'
const mainChunkGrouping = createMainChunkGrouping()

export const electronViteConfig: UserConfig = {
  main: {
    // A Vite `pre` plugin: Rollup-level plugins only see ids Vite's resolver leaves unresolved.
    plugins: [...LAYOUT_OWNER_FOLD_PLUGINS, createSucraseUnusedTransformersPlugin()],
    build: {
      // Use Rolldown’s in-process oxc minifier; esbuild mode depends on an undeclared hoisted package.
      minify: MAIN_MINIFY,
      // Hidden maps omit sourceMappingURL because packaging strips them; release CI uploads maps for crash decoding.
      sourcemap: 'hidden',
<<<<<<< HEAD
      // PR fixtures discard maps; official releases must always retain them.
      ...(process.env.TOPO_CI_MAIN_SOURCEMAPS === '0' &&
      topoBuildIdentity !== 'stable' &&
      topoBuildIdentity !== 'rc'
=======
      // Local builds and PR fixtures skip hidden maps unless opted in; official releases always retain them.
      ...(orcaBuildIdentity !== 'stable' &&
      orcaBuildIdentity !== 'rc' &&
      process.env.ORCA_MAIN_SOURCEMAPS !== '1'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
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
          createInheritedTopoIdentityFirstGuardPlugin(),
          createLayoutOwnerBannerGuardPlugin(),
          createMainCjsEntryShimPlugin(),
          createProcessHostDevRebuildPlugin(),
          createDarkBuildMarkerPlugin(),
          createSandboxedScriptBundlesPlugin(),
          createMainLocaleSubsetPlugin(),
          createMainEnglishSourceGuardPlugin()
        ]
      }
    },
    define: {
      TOPO_BUILD_IDENTITY: TOPO_BUILD_IDENTITY_LITERAL,
      TOPO_POSTHOG_WRITE_KEY: TOPO_POSTHOG_WRITE_KEY_LITERAL,
      TOPO_DIAGNOSTICS_TOKEN_URL: TOPO_DIAGNOSTICS_TOKEN_URL_LITERAL,
      ...bakedServiceUrlDefines(),
      TOPO_BUILD_COMMIT: TOPO_BUILD_COMMIT_LITERAL,
      ...DARK_BUILD_DEFINES
    },
    // @xterm/headless declares exports:null; point Vite directly at its published CJS main to permit inlining.
    resolve: {
      alias: {
        '@xterm/headless': resolve('node_modules/@xterm/headless/lib-headless/xterm-headless.js'),
        '@xterm/addon-serialize': resolve(
          'node_modules/@xterm/addon-serialize/lib/addon-serialize.js'
        )
      }
    }
  },
  preload: {
    plugins: LAYOUT_OWNER_FOLD_PLUGINS,
    define: DARK_BUILD_DEFINES,
    build: {
      minify: MAIN_MINIFY,
      externalizeDeps: false,
      rollupOptions: { output: ONE_BYTE_UNMINIFIED_OUTPUT }
    }
  },
  renderer: {
    // Shared node_modules installs must not share dependency optimization state across worktrees.
    cacheDir: resolve('.cache/vite/renderer'),
    define: {
      TOPO_BUILD_COMMIT: TOPO_BUILD_COMMIT_LITERAL,
      ...DARK_BUILD_DEFINES
    },
    resolve: {
      alias: {
        ...markdownParserAliases,
        // Pin the browser-safe UMD entry so an unpatched package.json cannot bundle lib/addon-ligatures.mjs (which imports node:diagnostics_channel).
        '@xterm/addon-ligatures': resolve(
          'node_modules/@xterm/addon-ligatures/lib/addon-ligatures.js'
        ),
        '@renderer': resolve('src/renderer/src'),
        '@': resolve('src/renderer/src')
      }
    },
    plugins: [
      ...LAYOUT_OWNER_FOLD_PLUGINS,
      react(reactPluginOptions()),
      tailwindcss(),
      createKatexWoff2OnlyPlugin(),
      createMinifyLocaleJsonPlugin(),
      createPdfjsViewerAssetsPlugin(),
      // The 6.5 KB emitter stays inlined: a .wasm loader needs a top-level await, which splits every renderer chunk.
      createInlinedWasmAssetsPlugin({ keepInlined: ['pierre-highlights-emitter'] }),
      createPierreHighlightsCoreAliasPlugin(),
      createPierreDiffsShikiStubPlugin(),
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
      // Give pop-out dashboard its own HTML/React root with shared preload API; retain index or overriding input drops electron-vite’s default entry.
      rollupOptions: {
        // Shared chunks must not import HTML entries that mount another React root.
        preserveEntrySignatures: 'strict',
        onwarn: ignoreIneffectiveDynamicImport,
        output: { charset: 'ascii' },
        input: {
          index: resolve('src/renderer/index.html'),
          popout: resolve('src/renderer/popout.html'),
          'remote-desktop': resolve('src/renderer/remote-desktop.html'),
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
