import { readFile } from 'node:fs/promises'
import { readRouteSnapshot } from '../../mobile-web-app/mobile-web-app-route-snapshot.mjs'
import { MOBILE_WEB_APP_DEPENDENCY_PATH } from '../../mobile-web-app/mobile-web-app-bundle-dependencies.mjs'
import { existsSync } from 'node:fs'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import {
  MOBILE_WEB_BUNDLE_ENTRYPOINT,
  hashedAsset,
  readDesktopVersion,
  readProtocolWindow,
  sha256Hex,
  writeMobileWebBundleTree,
  contentTypeForExtension
} from './mobile-web-bundle-manifest.mjs'
import { isDirectInvocation } from '../../tool-invocation/script-entry-detection.mjs'
import {
  ROUTE_SOURCE_LOADERS,
  assertRoutesCarryNoSynchronousExports,
  collectMobileWebAppRoutes,
  renderMobileWebAppRouteManifest,
  routePathnameFromKey
} from '../../mobile-web-app/mobile-web-app-route-manifest.mjs'
import { MOBILE_WEB_APP_PAGE_ROUTES, MOBILE_WEB_PAGE_ROUTES } from './mobile-web-page-routes.mjs'
import { readMobileIosMinimum } from './mobile-web-ios-minimum.mjs'
import { reactNativeSvgWebPlugin } from './react-native-svg-web-plugin.mjs'
import { packageBuildPlugin } from './one-package-build-plugin.mjs'
import {
  catalogKeyFilter,
  englishRuntimeScopePlugin,
  localeCatalogScopePlugin,
  pageCatalogKeyEvidence,
  readLocaleCatalogs
} from './mobile-web-locale-catalog-scope.mjs'
import {
  reactCompilerShim,
  mobileReactCompilerPlugin
} from './mobile-web-react-compiler-plugin.mjs'
import {
  MOBILE_WEB_APP_NATIVE_PARITY_STYLE,
  MOBILE_WEB_APP_ROOT_RESET,
  readMobileWebScrollbarStyle
} from './mobile-web-app-page-styles.mjs'
import { PAGE_GLOBALS_BANNER, bannerOnlyWhereScriptsRunFirst } from './page-globals-banner.mjs'
import { build as buildWithRolldown } from './rolldown-esbuild-adapter.mjs'
import {
  buildWithSourceMaps,
  shippedSourceMapsOrNone,
  writeMobileWebSourceMaps
} from './mobile-web-source-maps.mjs'
import { renameOutputsByContent, routeChunkNames } from './mobile-web-app-output-names.mjs'
import {
  ROUTE_ENTRY_NAMESPACE,
  appScreenOutputs,
  chunksToAbsorb,
  entryStaticClosure,
  isScriptOutput,
  routeScriptsInRunOrder,
  sharedModulesToMerge
} from './mobile-web-app-chunk-grouping.mjs'

const projectDir = fileURLToPath(new URL('../../../..', import.meta.url))
const mobileDir = join(projectDir, 'mobile')
const defaultAppDir = join(mobileDir, 'app')
const entryPoint = join(mobileDir, 'web-entry', 'index.tsx')
// Use packager guard’s output directory or independent constants can drift into missing packaged bundles.
const { MOBILE_WEB_BUNDLE_DIR: defaultOutDir } = createRequire(import.meta.url)(
  '../../desktop-distribution/runtime-verification/verify-packaged-mobile-web-bundle.cjs'
)
// The desktop serves this page, so a dark switch the desktop was built with reaches it too.
const { turnedOnDarkBuildDefines } = createRequire(import.meta.url)(
  '../../../dark-build-switches.cjs'
)

// Tie each Metro/RN-Web shim to the option implementing it so missing options fail with the shim’s name.
export const MOBILE_WEB_APP_SHIMS = [
  {
    // react-native has no browser build; react-native-web is the whole point of Route A.
    name: 'react-native-web-alias',
    appliesTo: (options) => options.alias?.['react-native'] === 'react-native-web'
  },
  {
    // RN ships untranspiled JSX inside .js files (expo-router's own build/ included).
    name: 'js-as-jsx',
    appliesTo: (options) => options.loader?.['.js'] === 'jsx'
  },
  {
    // RN code assumes a Hermes/Metro `global`; the browser only has `globalThis`.
    name: 'global-as-globalthis',
    appliesTo: (options) => options.define?.global === 'globalThis'
  },
  {
    // RN and Expo modules read process.env at module scope, before any of our code runs.
    name: 'process-banner',
    appliesTo: (options) => options.banner?.js?.includes('globalThis.process ??=') === true
  },
  {
    // Set jitless before module-scope schemas probe new Function, which otherwise emits CSP violations even when caught.
    name: 'zod-jitless-banner',
    appliesTo: (options) => options.banner?.js?.includes('__zod_globalConfig') === true
  },
  {
    // Alias all shared/mobile modules to mobile’s Zod, matching tsconfig and keeping salvage leaves in the container’s instance.
    name: 'one-zod',
    appliesTo: (options) => options.alias?.zod === MOBILE_ZOD_PACKAGE
  },
  {
    // lucide-react-native@1.14.0 reexports missing LucideProvider; bundlers reject what Metro tolerates. Patch only web build, preserving native package.
    name: 'lucide-barrel-provider',
    appliesTo: (options) =>
      options.plugins?.some((plugin) => plugin.name === LUCIDE_PLUGIN_NAME) === true
  },
  {
    // Shell has no durable localStorage (Android disabled, iOS session origin changes); bridge init/storage grant persists page-owned values.
    name: 'async-storage-over-the-bridge',
    appliesTo: (options) =>
      options.alias?.['@react-native-async-storage/async-storage'] === PAGE_ASYNC_STORAGE_MODULE
  },
  {
    // RN-Web hairline is 1 CSS px; native paints one device pixel.
    name: 'hairline-device-pixel',
    appliesTo: (options) =>
      options.plugins?.some((plugin) => plugin.name === HAIRLINE_PLUGIN_NAME) === true
  },
  {
    // Point imports that would ship a second build (or an unused part) of a package at what the page already loads.
    name: 'one-package-build',
    appliesTo: (options) => options.plugins?.includes(packageBuildPlugin) === true
  },
  reactCompilerShim,
  {
    // Neither bundler has require.context, so the route tree is generated and injected.
    name: 'route-manifest',
    appliesTo: (options) =>
      options.plugins?.some((plugin) => plugin.name === ROUTE_MANIFEST_PLUGIN_NAME) === true
  }
]

const PAGE_ASYNC_STORAGE_MODULE = join(
  mobileDir,
  'src/mobile-web-shell/bridge/page-storage/page-async-storage.ts'
)

// nodePaths cannot override shared modules’ root Zod resolution. Alias mobile’s package to match tsconfig and salvage/container instances; esbuild picks its ESM module entry.
const MOBILE_ZOD_PACKAGE = join(mobileDir, 'node_modules', 'zod')
const MOBILE_REACT_DOM_PACKAGE = join(mobileDir, 'node_modules', 'react-dom')

const ROUTE_MANIFEST_PLUGIN_NAME = 'orca-route-manifest'
const LUCIDE_PLUGIN_NAME = 'orca-lucide-barrel-provider'
const HAIRLINE_PLUGIN_NAME = 'orca-hairline-device-pixel'

const ENTRY_CHUNK_NAME = 'entry'

const ROUTE_MANIFEST_MODULE = /web-entry[\\/]route-manifest(\.ts)?$/

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Keep typed route-manifest file for TS/Metro resolution; replace only its body for web.
// Each route loads through a wrapper module, so its chunk stays recognizable as a route in the metafile.
function routeManifestPlugin(manifestSource, routes) {
  return {
    name: ROUTE_MANIFEST_PLUGIN_NAME,
    setup(build) {
      build.onLoad({ filter: ROUTE_MANIFEST_MODULE }, () => ({
        contents: manifestSource,
        loader: 'js',
        resolveDir: mobileDir
      }))
      if (routes.length === 0) {
        return
      }
      // Rolldown matches filters against `/` paths, even on Windows; the plugin callback sees `\`.
      const anySeparator = (pattern) => pattern.replace(/\\\\|\//g, '[\\\\/]')
      const routeImport = new RegExp(
        `^(?:${routes.map(({ module }) => anySeparator(escapeRegExp(module))).join('|')})$`
      )
      build.onResolve({ filter: routeImport }, (args) =>
        args.kind === 'dynamic-import'
          ? { path: args.path, namespace: ROUTE_ENTRY_NAMESPACE }
          : undefined
      )
      build.onLoad({ filter: /.*/, namespace: ROUTE_ENTRY_NAMESPACE }, (args) => ({
        contents: `export { default } from ${JSON.stringify(args.path)}\n`,
        loader: 'js',
        resolveDir: dirname(entryPoint)
      }))
    }
  }
}

// Reuse this shim in component render checks so icon builds match the page.
export const lucideBarrelPlugin = {
  name: LUCIDE_PLUGIN_NAME,
  setup(build) {
    build.onLoad({ filter: /lucide-react-native[\\/].*[\\/]context\.mjs$/ }, async (args) => ({
      contents: `${await readFile(args.path, 'utf8')}\nexport const LucideProvider = ({ children }) => children;\n`,
      loader: 'js'
    }))
  }
}

// expo-modules-core imports type names from empty modules, which Rolldown rejects; nothing in the file runs.
const expoTypeGlobalsPlugin = {
  name: 'orca-expo-type-globals',
  setup(build) {
    build.onLoad(
      { filter: /expo-modules-core[\\/]build[\\/]ts-declarations[\\/]global\.js$/ },
      () => ({ contents: 'export {};', loader: 'js' })
    )
  }
}

// Expo's server and Metro-dev branches, which the page never runs, use a direct eval. That one can read every
// name in its chunk, so the minifier shortened none of the boot chunk's; an indirect one sees only globals.
const expoIndirectEvalPlugin = {
  name: 'orca-expo-indirect-eval',
  setup(build) {
    build.onLoad(
      {
        filter:
          /[\\/](?:expo-modules-core[\\/]build[\\/]uuid[\\/]uuid\.web|expo[\\/]build[\\/]async-require[\\/]fetchThenEvalJs)\.js$/
      },
      async (args) => ({
        contents: (await readFile(args.path, 'utf8')).replace('return eval(', 'return (0, eval)('),
        loader: 'js'
      })
    )
  }
}

// Render checks bundle components on their own; share the page's module shims so they resolve alike.
export const mobileWebRenderCheckPlugins = [lucideBarrelPlugin, reactNativeSvgWebPlugin]

// react-native-web's own assignment, matched whole so an upgrade that moves it fails the build.
const RNW_HAIRLINE_ASSIGNMENT = 'StyleSheet.hairlineWidth = 1;'
// Round native hairline upward to 1/64 CSS px: WebKit floors exact 1/3 to 21/64 and paints nothing at 3×; 22/64 minimizes spill across rows.
const DEVICE_PIXEL_HAIRLINE_ASSIGNMENT =
  'StyleSheet.hairlineWidth = (function (ratio) {' +
  ' return Math.ceil((64 * (Math.round(0.4 * ratio) || 1)) / ratio) / 64; })' +
  "(typeof window !== 'undefined' && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1);"

const hairlineDevicePixelPlugin = {
  name: HAIRLINE_PLUGIN_NAME,
  setup(build) {
    build.onLoad(
      // Both builds: once a dependency requires it, esbuild resolves every importer to cjs.
      { filter: /react-native-web[\\/]dist[\\/](cjs[\\/])?exports[\\/]StyleSheet[\\/]index\.js$/ },
      async (args) => {
        const source = await readFile(args.path, 'utf8')
        if (!source.includes(RNW_HAIRLINE_ASSIGNMENT)) {
          throw new Error(`${HAIRLINE_PLUGIN_NAME}: ${args.path} no longer assigns hairlineWidth`)
        }
        return {
          contents: source.replace(RNW_HAIRLINE_ASSIGNMENT, DEVICE_PIXEL_HAIRLINE_ASSIGNMENT),
          loader: 'js'
        }
      }
    )
  }
}

/** Split out so a test can read the options MOBILE_WEB_APP_SHIMS claims, without a build. */
export function mobileWebAppBuildOptions(routes, catalogKeep = null) {
  return {
    // Fixed so no absolute path of this checkout can reach the output.
    absWorkingDir: mobileDir,
    entryPoints: [entryPoint],
    bundle: true,
    minify: true,
    // Virtual: write is false, so outdir only names the emitted files esbuild hands back.
    outdir: 'dist',
    write: false,
    // ESM splitting defers routes; IIFE/static imports emitted one 8.16MB script for 14 routes.
    format: 'esm',
    splitting: true,
    // esbuild hashes path-keyed inputs, not output bytes; renameOutputsByContent replaces checkout-dependent placeholders.
    chunkNames: '[hash]',
    // Pinned rather than defaulted, so the entry is found by name and not by elimination.
    entryNames: ENTRY_CHUNK_NAME,
    // Not an ios target: esbuild would turn \p{} literals into a new RegExp per call. verify holds
    // the output to app.json's iOS minimum instead.
    target: ['es2022'],
    // Keep ESM tree shaking when a dependency also requires the same package.
    mainFields: ['browser', 'module', 'main'],
    charset: 'utf8',
    legalComments: 'none',
    // No maps here: the shipped build adds external ones (buildWithSourceMaps). Keep unhashed/unwritten metafile for output/import classification.
    sourcemap: false,
    metafile: true,
    logLevel: 'silent',
    jsx: 'automatic',
    nodePaths: [join(mobileDir, 'node_modules')],
    alias: {
      // Linked packages can resolve their own React before nodePaths. Hooks and the renderer must share it.
      react: join(mobileDir, 'node_modules', 'react'),
      // An absolute package alias bypasses esbuild's browser export conditions for these subpaths.
      'react-dom/server': join(MOBILE_REACT_DOM_PACKAGE, 'server.browser.js'),
      'react-dom/static': join(MOBILE_REACT_DOM_PACKAGE, 'static.browser.js'),
      'react-dom': MOBILE_REACT_DOM_PACKAGE,
      'react-native': 'react-native-web',
      '@react-native-async-storage/async-storage': PAGE_ASYNC_STORAGE_MODULE,
      zod: MOBILE_ZOD_PACKAGE,
      // Shared composer helpers import the editor too; one copy, or its schema and selections disagree.
      '@tiptap/core': join(mobileDir, 'node_modules', '@tiptap', 'core'),
      '@tiptap/pm': join(mobileDir, 'node_modules', '@tiptap', 'pm')
    },
    plugins: [
      ...(catalogKeep ? [localeCatalogScopePlugin(localeCatalogDir, catalogKeep)] : []),
      englishRuntimeScopePlugin(mobileDir),
      routeManifestPlugin(renderMobileWebAppRouteManifest(routes), routes),
      lucideBarrelPlugin,
      expoTypeGlobalsPlugin,
      expoIndirectEvalPlugin,
      reactNativeSvgWebPlugin,
      hairlineDevicePixelPlugin,
      packageBuildPlugin,
      mobileReactCompilerPlugin
    ],
    resolveExtensions: [
      '.web.tsx',
      '.web.ts',
      '.web.jsx',
      '.web.js',
      '.tsx',
      '.ts',
      '.jsx',
      '.js',
      '.json'
    ],
    // Emit hashed same-origin images/font for reproducible IDs without base64 overhead in chunks; runtime previews may still use data URLs.
    loader: {
      ...ROUTE_SOURCE_LOADERS,
      '.png': 'file',
      '.jpg': 'file',
      '.jpeg': 'file',
      '.gif': 'file',
      '.webp': 'file',
      '.svg': 'file',
      '.woff2': 'file'
    },
    assetNames: '[hash]',
    // Root-absolute asset URLs remain correct at nested page routes.
    publicPath: '/assets',
    banner: { js: PAGE_GLOBALS_BANNER },
    define: {
      global: 'globalThis',
      __DEV__: 'false',
      'process.env.NODE_ENV': '"production"',
      'process.env.EXPO_OS': '"web"',
      'process.env.EXPO_ROUTER_IMPORT_MODE': '"sync"',
      // Named on the page an older iPhone gets instead of the app.
      'process.env.ORCA_IOS_MINIMUM': JSON.stringify(readMobileIosMinimum()),
      // Only a switch asked for: an off build stays byte-identical, and its switch reads off.
      ...turnedOnDarkBuildDefines()
    }
  }
}

// appDir is a seam for the tests, which bundle a scratch route tree; production always uses mobile/app.
// Page closure includes ancestor layouts as entry modules, not just route imports.
export async function mobileWebAppRouteClosure(routeModule) {
  return (
    readRouteSnapshot(routeModule) ??
    (await mobileWebAppModuleClosure(['app/_layout', 'app/h/_layout', routeModule]))
  )
}

// Measure source-module closure via metafile.inputs, distinct from browser static download closure.
// Support standalone components or layout+component; multi-entry builds need splitting:false and per-path output names.
// Parity pins use the same method, so divergence from this closure is a finding to investigate.
export async function mobileWebAppModuleClosure(entryModules, { absWorkingDir } = {}) {
  const base = mobileWebAppBuildOptions(MOBILE_WEB_PAGE_ROUTES)
  const result = await esbuild.build({
    ...base,
    // Census mutation needs its own source tree; production measures mobile/.
    ...(absWorkingDir ? { absWorkingDir } : {}),
    // Resolve extensionless routes so web siblings win; explicit .tsx would measure native-only code.
    entryPoints: entryModules.map((entry) =>
      resolve(absWorkingDir ?? base.absWorkingDir, entry.replace(/\.tsx?$/, ''))
    ),
    splitting: false,
    // `[dir]` too: `app/_layout` and `app/h/_layout` share a name.
    entryNames: '[dir]/[name]',
    plugins: base.plugins.filter((plugin) => plugin.name !== ROUTE_MANIFEST_PLUGIN_NAME),
    write: false,
    metafile: true,
    logLevel: 'silent'
  })
  const inputs = Object.keys(result.metafile.inputs)
  return {
    modules: inputs,
    /** Everything outside `node_modules`: this repository's own source, which a census reads. */
    local: inputs.filter((input) => !input.includes('node_modules'))
  }
}

// One lazily imported chunk per UI language; the page fetches only the active one after init.
const LOCALE_CATALOG_INPUT = /(^|\/)src\/i18n\/locales\/[^/]+\.json$/
const localeCatalogDir = join(mobileDir, 'src', 'i18n', 'locales')

function localeCatalogOutputs(metafile) {
  return new Set(
    Object.entries(metafile.outputs)
      .filter(([, output]) => {
        const inputs = Object.keys(output.inputs ?? {})
        return inputs.length > 0 && inputs.every((input) => LOCALE_CATALOG_INPUT.test(input))
      })
      .map(([output]) => basename(output))
  )
}

// The entry and its chunks, without locale catalogs: what the chunk fence and its sweep table count.
export function pageScriptCount(metafile) {
  const catalogs = localeCatalogOutputs(metafile)
  return Object.keys(metafile.outputs).filter(
    (output) => isScriptOutput(output) && !catalogs.has(basename(output))
  ).length
}

// esbuild keeps a whole namespace used as a value: `import { z }` or `z.core` ships ~200 KB of zod locale tables.
const ZOD_LOCALE_TABLE_INPUT = /\/zod\/v4\/locales\/(?!en\.js$)[^/]+$/

function assertNoZodLocaleTables(metafile) {
  const leaked = Object.values(metafile.outputs).flatMap(({ inputs }) =>
    Object.entries(inputs)
      .filter(
        ([input, { bytesInOutput }]) => bytesInOutput > 0 && ZOD_LOCALE_TABLE_INPUT.test(input)
      )
      .map(([input]) => input)
  )
  if (leaked.length > 0) {
    throw new Error(
      `[build-mobile-web-app-bundle] ${String(leaked.length)} zod locale tables reached the page (${leaked[0]}, …); ` +
        "use `import * as z from 'zod'`, and import nested namespaces like `z.core` directly"
    )
  }
}

// A direct eval can read any name in its chunk, so the minifier keeps them all: one cost the boot chunk ~280 KB.
function assertNoDirectEval(outputFiles) {
  const found = outputFiles
    .filter(({ path }) => isScriptOutput(path))
    .map(({ text }) => /.{0,80}(?<![.\w$])eval\(.{0,40}/.exec(text)?.[0])
    .find(Boolean)
  if (found) {
    throw new Error(
      `[build-mobile-web-app-bundle] a direct eval reached the page (${found}); call it as \`(0, eval)(…)\` so names still minify`
    )
  }
}

function entryOutput(metafile) {
  const path = Object.keys(metafile.outputs).find(
    (output) => basename(output) === `${ENTRY_CHUNK_NAME}.js`
  )
  if (!path) {
    throw new Error('[build-mobile-web-app-bundle] the bundler emitted no entry script')
  }
  return path
}

// The page's scripts as shipped: a first build finds the small shared chunks and the catalog keys the
// page's modules can name (catalog contents never steer the module graph); a second merges those
// chunks and scopes each locale catalog to those keys. `catalogKeep` is that scope.
export async function buildMobileWebAppScripts(routes) {
  const chunks = { lazyRouteModule: ROUTE_MANIFEST_MODULE }
  const split = await buildWithRolldown(mobileWebAppBuildOptions(routes), chunks)
  const entryOutputPath = entryOutput(split.metafile)
  const sharedModules = sharedModulesToMerge(split.metafile, entryOutputPath)
  const catalogKeep = catalogKeyFilter(await pageCatalogKeyEvidence(split.metafile, mobileDir))
  const result = await buildWithSourceMaps(mobileWebAppBuildOptions(routes, catalogKeep), {
    ...chunks,
    moduleGroups: [sharedModules, ...chunksToAbsorb(split.metafile, entryOutputPath, sharedModules)]
  })
  return { ...result, catalogKeep }
}

export async function bundleMobileWebApp({ appDir = defaultAppDir } = {}) {
  const routes = await collectMobileWebAppRoutes(appDir)
  await assertRoutesCarryNoSynchronousExports(routes)
  const result = await buildMobileWebAppScripts(routes)
  assertNoZodLocaleTables(result.metafile)
  assertNoDirectEval(result.outputFiles)
  const entryOutputPath = entryOutput(result.metafile)
  const outputFiles = bannerOnlyWhereScriptsRunFirst(result.metafile, result.outputFiles)
  const renamed = renameOutputsByContent(result.metafile, outputFiles)
  const sourceMaps = shippedSourceMapsOrNone(result, outputFiles, renamed, projectDir)
  const entry = renamed.get(basename(entryOutputPath))
  const byName = (left, right) => (left.name < right.name ? -1 : 1)
  const others = [...renamed.entries()]
    .filter(([emittedName]) => emittedName !== basename(entryOutputPath))
    .map(([emittedName, output]) => ({ emittedName, ...output }))
  // Chunks keep their new name into the served path: the entry imports them by it, and
  // publicPath has already made that specifier /assets/<name>.
  const chunks = others.filter(({ emittedName }) => isScriptOutput(emittedName)).sort(byName)
  const images = others.filter(({ emittedName }) => !isScriptOutput(emittedName)).sort(byName)
  const closure = entryStaticClosure(result.metafile, entryOutputPath)
  const catalogOutputs = localeCatalogOutputs(result.metafile)
  const appOutputs = appScreenOutputs(result.metafile, routes, entryOutputPath)
  const scriptsOf = routeScriptsInRunOrder(result.metafile, entryOutputPath)
  const pageRoutes = routes.filter(
    ({ key }) => key.startsWith('./h/') && routePathnameFromKey(key) !== null
  )
  const aheadScripts = [...new Set(pageRoutes.flatMap(({ module }) => scriptsOf.get(module)))]
  return {
    script: entry.bytes,
    sourceMaps,
    chunks,
    images,
    catalogChunks: chunks.filter(({ emittedName }) => catalogOutputs.has(emittedName)),
    appFiles: others.filter(({ emittedName }) => appOutputs.has(emittedName)),
    // Count final renamed bytes; metafile sizes predate longer hashes but still identify static imports.
    entryStaticBytes: [...closure].reduce(
      (total, path) => total + (renamed.get(basename(path))?.bytes.byteLength ?? 0),
      0
    ),
    // The scripts that run before any route, which old phones must still run to hear they are too old.
    entryStaticAssets: [...closure].map((path) => `assets/${renamed.get(basename(path)).name}`),
    chunkCount: pageScriptCount(result.metafile),
    routeKeys: routes.map((route) => route.key),
    routeChunks: routeChunkNames(result.metafile, routes, renamed),
    // The page loads a next screen's scripts ahead one at a time, so it needs their names. Each route lists positions
    // in `names`, because most scripts are shared and the page has a size budget.
    routeScripts: {
      names: aheadScripts.map((path) => renamed.get(basename(path)).name),
      routes: Object.fromEntries(
        pageRoutes.map(({ key, module }) => [
          routePathnameFromKey(key),
          scriptsOf.get(module).map((path) => aheadScripts.indexOf(path))
        ])
      )
    },
    catalogKeep: result.catalogKeep
  }
}

// Reject declared screens missing from bundled tree or phones silently paint Unmatched routes.
export function resolveMobileWebPageRoutes(routeKeys, declared = MOBILE_WEB_PAGE_ROUTES) {
  const bundled = new Set(routeKeys.map(routePathnameFromKey).filter((path) => path !== null))
  for (const route of declared) {
    if (!bundled.has(route.pathname)) {
      throw new Error(
        `[build-mobile-web-app-bundle] declared page route ${route.pathname} has no module in the bundle`
      )
    }
  }
  // Update this explicit mapping when declarations gain fields or the strict manifest silently drops them (e.g. optionalGrants).
  // Omit empty optionalGrants since shell treats absent/empty identically.
  return declared.map((route) => ({
    pathname: route.pathname,
    grants: [...route.grants],
    ...(route.optionalGrants === undefined || route.optionalGrants.length === 0
      ? {}
      : { optionalGrants: [...route.optionalGrants] }),
    ...(route.canOwnHostArea === true ? { canOwnHostArea: true } : {}),
    ...(route.canOwnHostAreaAcrossLayouts === true ? { canOwnHostAreaAcrossLayouts: true } : {})
  }))
}

// Alternate appDir needs matching pageRoutes because real declarations name only the production tree.
export async function buildMobileWebAppBundle({
  appDir,
  outDir = defaultOutDir,
  pageRoutes = MOBILE_WEB_PAGE_ROUTES,
  appPageRoutes = appDir === undefined ? MOBILE_WEB_APP_PAGE_ROUTES : [],
  // Only the shipped tree pays for brotli-11; tests and verify's scratch builds read raw assets.
  brotli = false
} = {}) {
  const [
    desktopVersion,
    protocolWindow,
    // scriptFacts: entryStaticBytes, entryStaticAssets, chunkCount and routeChunks, returned as they are.
    {
      script,
      sourceMaps,
      chunks,
      images,
      catalogChunks,
      appFiles,
      routeKeys,
      catalogKeep,
      routeScripts,
      ...scriptFacts
    },
    scrollbarStyle
  ] = await Promise.all([
    readDesktopVersion(),
    readProtocolWindow(),
    bundleMobileWebApp({ appDir }),
    readMobileWebScrollbarStyle(projectDir)
  ])
  const catalogs = await readLocaleCatalogs(localeCatalogDir, catalogKeep)
  // Names already hash final bytes, so hashedAsset must reproduce them.
  const scriptAsset = hashedAsset(script, 'js')
  const catalogChunkSet = new Set(catalogChunks)
  const appFileSet = new Set(appFiles)
  const assetOf = (output) => ({
    ...hashedAsset(output.bytes, extname(output.name).slice(1)),
    // Shells that read catalogs from the host skip these; older shells download them as before.
    ...(catalogChunkSet.has(output) ? { kind: 'catalog' } : {})
  })
  const outputs = [...chunks, ...images]
  const written = [scriptAsset, ...outputs.filter((output) => !appFileSet.has(output)).map(assetOf)]

  // Root-absolute URLs survive nested routes; CSP allows only about: base. ESM entry/chunks load under existing self policy.
  const html =
    '<!doctype html>\n<html lang="en" data-orca-scrollbars="sleek">\n<head>\n<meta charset="utf-8" />\n' +
    // Shell owns safe-area padding/insets; viewport-fit=cover would invite page-side double padding.
    '<meta name="viewport" content="width=device-width, initial-scale=1" />\n' +
    // Empty favicon prevents repeated unmanifested /favicon.ico requests/403s; WebView needs no tab icon asset.
    '<link rel="icon" href="data:," />\n' +
    `<title>Orca</title>\n${MOBILE_WEB_APP_ROOT_RESET}\n${MOBILE_WEB_APP_NATIVE_PARITY_STYLE}\n<style id="orca-scrollbars">${scrollbarStyle}</style>\n</head>\n<body>\n<div id="root"></div>\n` +
    `<script type="application/json" id="orca-route-scripts">${JSON.stringify(routeScripts)}</script>\n` +
    `<script type="module" src="/${scriptAsset.path}"></script>\n</body>\n</html>\n`
  const indexBytes = Buffer.from(html, 'utf8')
  const indexAsset = {
    bytes: indexBytes,
    path: MOBILE_WEB_BUNDLE_ENTRYPOINT,
    sha256: sha256Hex(indexBytes),
    byteLength: indexBytes.byteLength,
    contentType: contentTypeForExtension('html')
  }

  const { manifest } = await writeMobileWebBundleTree({
    outDir,
    written: [indexAsset, ...written],
    app:
      appPageRoutes.length === 0
        ? undefined
        : {
            written: outputs.filter((output) => appFileSet.has(output)).map(assetOf),
            routes: resolveMobileWebPageRoutes(routeKeys, appPageRoutes)
          },
    catalogs,
    desktopVersion,
    protocolWindow,
    routes: resolveMobileWebPageRoutes(routeKeys, pageRoutes),
    brotli
  })
  return {
    manifest,
    sourceMaps,
    outDir,
    routeKeys,
    ...scriptFacts,
    // Everything the routes import that is not a script, which is the rest of the asset budget.
    imageCount: images.filter((image) => !appFileSet.has(image)).length,
    appScriptCount: chunks.filter((chunk) => appFileSet.has(chunk)).length,
    catalogChunkCount: catalogChunks.length,
    catalogBytes: catalogChunks.reduce((total, { bytes }) => total + bytes.byteLength, 0)
  }
}

if (isDirectInvocation(import.meta.url, process.argv[1])) {
  if (!existsSync(MOBILE_WEB_APP_DEPENDENCY_PATH)) {
    console.error(
      '[build-mobile-web-app-bundle] mobile/ dependencies are not installed; run `pnpm -C mobile install --frozen-lockfile`'
    )
    process.exit(1)
  }
  try {
    const { manifest, sourceMaps, outDir, routeKeys, entryStaticBytes, chunkCount } =
      await buildMobileWebAppBundle({ brotli: true })
    await writeMobileWebSourceMaps({ outDir, sourceMaps, manifest, projectDir }).catch((error) => {
      // Maps are published for crash reports; the page ships without them.
      console.warn(`[build-mobile-web-app-bundle] no source maps written: ${error.message}`)
    })
    console.log(
      `[build-mobile-web-app-bundle] OK — ${String(routeKeys.length)} route(s), ` +
        `${String(chunkCount)} chunk(s), ${String(entryStaticBytes)} bytes before the first route, ` +
        `${String(manifest.assets.length)} asset(s) + ${String(manifest.app?.assets.length ?? 0)} for the app's own screens, ` +
        `${String(manifest.totalBytes)} bytes, ` +
        `buildId ${manifest.buildId} -> ${outDir}`
    )
  } catch (error) {
    // The route guards fail here by design, and every throw on this path already names its
    // source, so a stack only buries which route and which export.
    console.error(error.message)
    process.exit(1)
  }
}
