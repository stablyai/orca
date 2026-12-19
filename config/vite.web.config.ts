import { markdownParserAliases } from './build-plugins/markdown-parser-exports.ts'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import { Features } from 'lightningcss'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { createKatexWoff2OnlyPlugin } from './build-plugins/katex-woff2-only.ts'
import { createRendererCssSupportedFallbacksPlugin } from './build-plugins/renderer-css-supported-fallbacks.ts'
import { createMinifyLocaleJsonPlugin } from './build-plugins/minify-locale-json.ts'
import { createPdfjsViewerAssetsPlugin } from './build-plugins/pdfjs-viewer-assets.ts'
import { createInlinedWasmAssetsPlugin } from './build-plugins/inlined-wasm-assets.ts'
import { createPierreHighlightsCoreAliasPlugin } from './build-plugins/pierre-highlights-core-alias.ts'
import { createPierreDiffsShikiStubPlugin } from './build-plugins/pierre-diffs-shiki-stub.ts'
import { createViteCacheRetentionPlugin } from './build-plugins/vite-cache-retention.ts'
import {
  ignoreIneffectiveDynamicImport,
  RENDERER_CHUNK_SIZE_WARNING_LIMIT_KB
} from './build-plugins/rollup-warning-filter.ts'
import { reactPluginOptions } from './build-plugins/react-compiler.ts'
import { createDarkBuildMarkerPlugin } from './build-plugins/dark-build-marker.ts'
import { resolveBuildSourceCommit } from './scripts/build-identity/build-source-commit.mjs'

const { darkBuildDefines }: { darkBuildDefines: () => Record<string, string> } = createRequire(
  import.meta.url
)('./dark-build-switches.cjs')

export default defineConfig({
  root: resolve('src/renderer'),
  // Keep direction selectors in sync with the desktop renderer.
  css: { lightningcss: { exclude: Features.DirSelector } },
  cacheDir: resolve('.cache/vite/web'),
  // Resolve assets relatively for reverse-proxy pairing prefixes such as /orca/web-index.html.
  base: './',
  plugins: [
    createDarkBuildMarkerPlugin(),
    react(reactPluginOptions()),
    tailwindcss(),
    createRendererCssSupportedFallbacksPlugin(),
    createKatexWoff2OnlyPlugin(),
    createMinifyLocaleJsonPlugin(),
    createPdfjsViewerAssetsPlugin(),
    // The 6.5 KB emitter stays inlined: a .wasm loader needs a top-level await, which splits every renderer chunk.
    createInlinedWasmAssetsPlugin({ keepInlined: ['pierre-highlights-emitter'] }),
    createPierreHighlightsCoreAliasPlugin(),
    createPierreDiffsShikiStubPlugin(),
    createViteCacheRetentionPlugin()
  ],
  define: {
    ORCA_BUILD_COMMIT: JSON.stringify(resolveBuildSourceCommit()),
    // Paired web clients never ask; the host's own desktop does.
    ORCA_AGENT_HOOK_CONSENT_ACTIVE: 'false',
    ...darkBuildDefines()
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
  build: {
    outDir: resolve('out/web'),
    emptyOutDir: true,
    reportCompressedSize: false,
    chunkSizeWarningLimit: RENDERER_CHUNK_SIZE_WARNING_LIMIT_KB,
    target: 'es2022',
    // Match Tailwind CSS v4's browser floor so Lightning CSS minify does not re-emit lab() fallbacks.
    cssTarget: ['chrome111', 'safari16.4', 'firefox128'],
    rollupOptions: {
      input: resolve('src/renderer/web-index.html'),
      onwarn: ignoreIneffectiveDynamicImport,
      output: { charset: 'ascii' }
    }
  },
  worker: {
    format: 'es',
    plugins: () => [createInlinedWasmAssetsPlugin(), createPierreDiffsShikiStubPlugin()],
    rollupOptions: {
      output: { charset: 'ascii' }
    }
  }
})
