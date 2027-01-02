import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brotliDecompressSync } from 'node:zlib'
import { buildMobileWebAppBundle } from './build-mobile-web-app-bundle.mjs'
import { isDirectInvocation } from '../../tool-invocation/script-entry-detection.mjs'
import { assertNoCarriageReturnsInSource } from './mobile-web-source-line-endings.mjs'
import {
  loadMobileWebManifestContract,
  MOBILE_WEB_MANIFEST_CONTRACT
} from './mobile-web-manifest-contract.mjs'
import {
  entryIosMinimum,
  findFeaturesPastIosMinimum,
  readMobileIosMinimum
} from './mobile-web-ios-minimum.mjs'
import {
  MOBILE_WEB_BUNDLE_DIR as defaultBundleDir,
  assertMobileWebBundleBuilt
} from '../../desktop-distribution/runtime-verification/verify-packaged-mobile-web-bundle.cjs'
import {
  contentAssetName,
  MOBILE_WEB_BUNDLE_ENTRYPOINT,
  mobileWebBundleBrotliPath,
  sha256Hex
} from './mobile-web-bundle-manifest.mjs'

const projectDir = fileURLToPath(new URL('../../../..', import.meta.url))

// Derive asset ceiling as chunks+images+document so chunk overflow reports splitting cause before generic count; flat ceiling drifts as routes grow.
// The scripts only the app's own screens load are listed apart, so they are not among what a released phone counts.
export function mobileWebAppBundleMaxAssets(
  routeCount,
  imageCount,
  catalogChunkCount = 0,
  appScriptCount = 0
) {
  return (
    mobileWebAppBundleMaxChunks(routeCount) - appScriptCount + catalogChunkCount + imageCount + 1
  )
}

// UI-language catalogs have their own allowance, like the font: one chunk per non-English locale,
// fetched only for the active language, never before the first route. Code keeps its own fence.
// 4.5 MiB covers the 10 translated locale chunks: ~4.11 MiB as of 2026-12-11, ~3.73 MiB once each was
// scoped to the keys the page's own modules name (mobile-web-locale-catalog-scope.mjs).
// +0.25 MiB for the words of the app's own screens (Home, Settings), at 4,807,360 bytes (2026-12-28).
// +0.125 MiB at 4,969,387 bytes, 11 KB under the fence after three days of new words (2026-12-31).
export const MOBILE_WEB_APP_BUNDLE_MAX_CATALOG_CHUNKS = 10
export const MOBILE_WEB_APP_BUNDLE_MAX_CATALOG_BYTES = 4.875 * 1024 * 1024
// A budget, not a frame limit: the host sends a catalog as plain JSON in one reply (gzipped when the phone
// reads compressed frames) under the 4 MiB REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES. This keeps the first-paint
// read short and the page's gzipped stored copy under DEVICE_STORE_MAX_VALUE_LENGTH.
export const MOBILE_WEB_APP_HOST_CATALOG_MAX_BYTES = 1024 * 1024

// Our own fence on the page's code, well inside the phone contract (32 MiB total, 10 MiB per asset in
// manifest-contract.ts); routes are split and the entry is capped below, so no one asset nears 10 MiB.
// Split by startup cost vs assets loaded on use: the eager budget holds everything the page may load
// to open (all code, fonts outside the terminal allowance, images the document names); the on-demand
// budget holds only files outfitSheetsOnDemand proves are fetched when used, and any that the document
// names count as eager. The phone shell still downloads each on-demand file to disk once per bundle
// update (shellDownloadedAssets), so this budget also bounds that download.
// Eager: main's own fence. 11 MiB since reverting #48282 put the diagram engine back in it, at 11,479,156
// bytes (2026-11-24); +16 KiB when main reached 11,534,272 and item reply targets added ~1.8 KB (2026-11-26).
// +1 MiB when React Compiler's memo caches took it from 11,530,494 to 12,657,291 (2026-11-27);
// +16 KiB for main's growth since, 94 merges touching mobile code, to 12,699,706 (2026-11-28);
// +240 KiB of room at 12,700,609 while the compiler's memo-cache cost is trimmed (2026-11-28);
// +32 KiB when main reached 12,960,875 after message replies (#42650) crossed the 12,959,744 fence (2026-12-04);
// +128 KiB for the teammate shared-agent screens (~70 KB) on top of that.
// +64 KiB when main reached 13,137,419, ~20 KB more than two hours before (2026-12-30).
// +256 KiB when main crossed it at 13,191,402, with ~35 phone fixes of ~4 KB each in review (2026-12-30).
// +96 KiB at 13,395,633 for the last ~15 of those fixes; to come back down to the real size after them.
// +128 KiB at 13,525,524 after the iOS 27 look (#97293), for ~12 crash fixes in review; same promise.
// +16 KiB for updating a computer from the Feed (13,028 bytes, #96900) with main at 13,668,020 (2026-12-31).
// +64 KiB at 13,687,132 for the last crash fixes before the release; to come back down after them (2026-12-31).
// +64 KiB for the iPhone Duo: its side strip and the opened, two-sided Home, at 13,766,460 (2026-12-31).
// +64 KiB at 13,815,901, 12 KB under the fence, with more iPhone Duo screens in review (2026-12-31).
// +64 KiB at 13,877,407, 16 KB under the fence at ~5 KB an hour (2026-12-31).
// +8 KiB for the Android multi-window session menu and its native.window.open bridge verb (2027-01-01).
export const MOBILE_WEB_APP_BUNDLE_MAX_EAGER_BYTES = 12 * 1024 * 1024 + 1352 * 1024
// What only the app's own screens (Home, Settings) load; phones fetch it once per page update.
export const MOBILE_WEB_APP_BUNDLE_MAX_APP_BYTES = 1024 * 1024
export const MOBILE_WEB_APP_BUNDLE_MAX_ON_DEMAND_BYTES = 1024 * 1024
export const MOBILE_WEB_APP_BUNDLE_MAX_ON_DEMAND_FILE_BYTES = 128 * 1024

const OUTFIT_SHEET_DIR = join(projectDir, 'src', 'shared', 'bot-mascots', 'outfits')

// Each outfit's sheet ships as its own image, fetched only when a picture wears that outfit, never
// inlined in code. Returns the sheets the page document never names, so a page with no outfits loads none.
export async function outfitSheetsOnDemand(manifest, bundleDir) {
  const document = await readFile(join(bundleDir, MOBILE_WEB_BUNDLE_ENTRYPOINT), 'utf8')
  const sheets = (await readdir(OUTFIT_SHEET_DIR)).filter((name) => name.endsWith('.webp'))
  const onDemand = []
  for (const name of sheets) {
    const file = contentAssetName(sha256Hex(await readFile(join(OUTFIT_SHEET_DIR, name))), 'webp')
    const asset = manifest.assets.find((entry) => entry.path === `assets/${file}`)
    if (!asset) {
      fail(`outfit sheet ${name} is not its own image in the bundle, so it was inlined or dropped`)
    }
    if (!document.includes(file)) {
      onDemand.push({ name, byteLength: asset.byteLength })
    }
  }
  return onDemand
}

export function assertOnDemandFits(onDemand) {
  const tooBig = onDemand.find(
    (file) => file.byteLength > MOBILE_WEB_APP_BUNDLE_MAX_ON_DEMAND_FILE_BYTES
  )
  if (tooBig) {
    fail(
      `on-demand file ${tooBig.name} is ${String(tooBig.byteLength)} bytes, over the per-file budget of ` +
        `${String(MOBILE_WEB_APP_BUNDLE_MAX_ON_DEMAND_FILE_BYTES)}`
    )
  }
  const bytes = onDemand.reduce((total, file) => total + file.byteLength, 0)
  if (bytes > MOBILE_WEB_APP_BUNDLE_MAX_ON_DEMAND_BYTES) {
    fail(
      `on-demand files are ${String(bytes)} bytes, over the budget of ${String(MOBILE_WEB_APP_BUNDLE_MAX_ON_DEMAND_BYTES)}`
    )
  }
  return bytes
}

// Only these licensed terminal fonts have their own allowance; other fonts (KaTeX's) and code count.
// The page fetches each only when the terminal draws with it, so none weighs on first open.
export const MOBILE_WEB_APP_TERMINAL_FONT_MAX_BYTES = 1300 * 1024
const APPROVED_TERMINAL_FONTS = [
  // Symbols Nerd Font Mono, identical to desktop's.
  ['8efa6ba89f0a1f3eefde028f36aa64a13e36282e15ea0ca6929c664501037467', 1_177_916],
  // The terminal font setting's JetBrains Mono, Fira Code and Geist Mono, latin and latin-ext.
  ['18be452724bfdc236c074ca94a249a7f41a86752c7d04ab258ce9ed5651f6a7e', 40_404],
  ['79bfdab9ba467e26eea4122e6f2567e188dd8a09a8c730d501fc487c4ab99c6e', 15_196],
  ['771bf4b79a97fc005d12866168bd39d868a9dd3d5903008fe8b796723c8a56f4', 36_276],
  ['801677342d1191c5e964719bbcb5834f5da3c39a00e1e1501f450b1379fcc116', 13_272],
  ['684ad5b531f81d43c1e8c7038262d5db7cdc1f68006e04d6c7769efa8d33c8cc', 23_128],
  ['1a189eb997c3e2ece68373e387afaec9e8617424186c4b1ab3cff7c54ba6223b', 14_696]
]

export function mobileWebAppBundleBudgetBytes(manifest) {
  const fontBytes = manifest.assets
    .filter((asset) =>
      APPROVED_TERMINAL_FONTS.some(
        ([sha256, byteLength]) =>
          asset.path === `assets/${contentAssetName(sha256, 'woff2')}` &&
          asset.sha256 === sha256 &&
          asset.contentType === 'font/woff2' &&
          asset.byteLength === byteLength
      )
    )
    .reduce((total, asset) => total + asset.byteLength, 0)
  return manifest.totalBytes - (fontBytes <= MOBILE_WEB_APP_TERMINAL_FONT_MAX_BYTES ? fontBytes : 0)
}

// Measure sorted route prefixes with routes.slice(0,n), excluding locale catalogs: distinct importer sets determine chunks, not route count.
// Re-measure table with measure-mobile-web-app-chunk-sweep.mjs when routes change; it is envelope’s only input, and pins must fail rather than permit arbitrary ceiling bumps.
export const MOBILE_WEB_APP_BUNDLE_SCRIPT_SWEEP = [
  ['./_layout.tsx', 4],
  ['./about.tsx', 6],
  ['./appearance-settings.tsx', 8],
  ['./browser-settings.tsx', 10],
  ['./h/[hostId]/[...page].tsx', 12],
  ['./h/[hostId]/accounts.tsx', 14],
  ['./h/[hostId]/agent-history/[worktreeId].tsx', 19],
  ['./h/[hostId]/automations.tsx', 22],
  ['./h/[hostId]/edit.tsx', 23],
  ['./h/[hostId]/files/[worktreeId].tsx', 32],
  ['./h/[hostId]/files/preview/[worktreeId].tsx', 42],
  ['./h/[hostId]/group/[groupId].tsx', 51],
  ['./h/[hostId]/history/[worktreeId].tsx', 52],
  ['./h/[hostId]/index.tsx', 63],
  ['./h/[hostId]/items/[worktreeId].tsx', 64],
  ['./h/[hostId]/mcp.tsx', 66],
  ['./h/[hostId]/new-workspace.tsx', 74],
  ['./h/[hostId]/pr/[worktreeId].tsx', 75],
  ['./h/[hostId]/review/[worktreeId].tsx', 85],
  ['./h/[hostId]/session/[worktreeId].tsx', 83],
  ['./h/[hostId]/shared/[environmentId]/[sessionId].tsx', 92],
  ['./h/[hostId]/shared/[environmentId]/index.tsx', 99],
  ['./h/[hostId]/source-control/[worktreeId].tsx', 100],
  ['./h/[hostId]/tasks.tsx', 110],
  ['./h/_layout.tsx', 112],
  ['./host-settings.tsx', 113],
  ['./index.tsx', 127],
  ['./native-chat-settings.tsx', 128],
  ['./notifications.tsx', 130],
  ['./settings.tsx', 132],
  ['./terminal-font-settings.tsx', 136],
  ['./terminal-keys.tsx', 137],
  ['./terminal-settings.tsx', 139],
  ['./voice-settings.tsx', 140]
]

const sweptScripts = MOBILE_WEB_APP_BUNDLE_SCRIPT_SWEEP.map(([, scripts]) => scripts)

// Marginal script cost per added route defines measured envelope’s worst-case slope.
export const MOBILE_WEB_APP_BUNDLE_ROUTE_SCRIPT_SPREAD = sweptScripts
  .slice(1)
  .map((scripts, index) => scripts - sweptScripts[index])

// Allow four chunks of measured refactor-only drift per head, never cumulative; larger change requires fresh sweep rather than inflated margin.
export const MOBILE_WEB_APP_BUNDLE_SCRIPT_MARGIN = 4

// Ceiling is swept maximum+margin, flat below sweep length, growing by worst measured route beyond it; test both excess and unused headroom.
// Route count remains sole term: a deferred engine must be one artifact, not admit a library's per-type chunks through a new allowance. Entry closure budget below catches collapsed splitting.
export function mobileWebAppBundleMaxChunks(routeCount) {
  const beyondTheSweep = Math.max(0, routeCount - MOBILE_WEB_APP_BUNDLE_SCRIPT_SWEEP.length)
  return (
    sweptScripts.at(-1) +
    MOBILE_WEB_APP_BUNDLE_SCRIPT_MARGIN +
    Math.max(...MOBILE_WEB_APP_BUNDLE_ROUTE_SCRIPT_SPREAD) * beyondTheSweep
  )
}

// Bound entry/static-import closure before first paint: dropping splitting or statically importing a route can ship slow first-open.
// Expo-router needs synchronous unstable_settings only on layouts; re-measure budget before making another route static, not as a per-route escape hatch.
export const MOBILE_WEB_APP_BUNDLE_MAX_ENTRY_BYTES = 3 * 1024 * 1024

/** Every tree whose bytes reach the buildId, so a CRLF checkout cannot fork it. */
export const MOBILE_WEB_APP_SOURCE_DIRS = [
  join(projectDir, 'mobile', 'web-entry'),
  join(projectDir, 'mobile', 'app'),
  join(projectDir, 'mobile', 'src')
]

class VerificationError extends Error {}

function fail(message) {
  throw new VerificationError(message)
}

// Load phone’s manifest asset ceiling from contract through esbuild, which resolves extensionless TS imports; never copy native shell count.
export async function readMobileWebBundleMaxAssets() {
  const { MOBILE_WEB_BUNDLE_RELEASED_SHELL_MAX_ASSETS: ceiling } =
    await loadMobileWebManifestContract()
  if (typeof ceiling !== 'number') {
    fail(
      `${MOBILE_WEB_MANIFEST_CONTRACT} exports no MOBILE_WEB_BUNDLE_RELEASED_SHELL_MAX_ASSETS to bound the build with`
    )
  }
  return ceiling
}

// Every phone the App Store installs on loads this page; a feature its WebKit lacks fails the chunk or the call.
async function assertWithinIosMinimum(bundleDir, manifest, entryStaticAssets) {
  const minimum = readMobileIosMinimum()
  const entryMinimum = entryIosMinimum(minimum)
  const entry = new Set(entryStaticAssets)
  const scripts = [...manifest.assets, ...(manifest.app?.assets ?? [])].filter((asset) =>
    asset.contentType.startsWith('text/javascript')
  )
  const found = []
  for (const asset of scripts) {
    // Shipped builds keep only the .br copy of compressed scripts; inflate when declared.
    const source =
      asset.brotliByteLength !== undefined
        ? brotliDecompressSync(
            await readFile(join(bundleDir, mobileWebBundleBrotliPath(asset.path)))
          ).toString('utf8')
        : await readFile(join(bundleDir, asset.path), 'utf8')
    const floor = entry.has(asset.path) ? entryMinimum : minimum
    for (const feature of findFeaturesPastIosMinimum(source, asset.path, floor)) {
      found.push({ ...feature, path: asset.path, floor })
    }
  }
  if (found.length > 0) {
    fail(
      `the page uses ${String(found.length)} feature(s) older iOS lacks. app.json's ios.deploymentTarget ` +
        `is ${minimum}, and the scripts that run before any route must also run on ${entryMinimum}:\n${found
          .map(
            ({ path, floor, feature, since, text }) =>
              `  ${path} (held to iOS ${floor}): ${feature} needs iOS ${since}: ${text}`
          )
          .join('\n')}`
    )
  }
}

async function buildIntoScratch() {
  const scratch = await mkdtemp(join(tmpdir(), 'orca-mobile-web-app-verify-'))
  try {
    return await buildMobileWebAppBundle({ outDir: join(scratch, 'mobile-web') })
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

// bundleDir is a seam for the tests, which verify a scratch build; the script always verifies out/.
export async function verifyMobileWebAppBundle({ bundleDir = defaultBundleDir } = {}) {
  for (const directory of MOBILE_WEB_APP_SOURCE_DIRS) {
    await assertNoCarriageReturnsInSource(directory)
  }

  const manifest = assertMobileWebBundleBuilt(bundleDir)

  // The shipped tree is the other build of the pair, so one rebuild also proves the output is reproducible.
  const fresh = await buildIntoScratch()
  if (fresh.manifest.buildId !== manifest.buildId) {
    fail(
      `${bundleDir} is stale or the build is not reproducible: it carries buildId ${manifest.buildId}, ` +
        `a fresh build produces ${fresh.manifest.buildId}. If rebuilding does not fix it, the build is not reproducible`
    )
  }
  // After the buildId check, so the fresh build's entry closure names these very bytes.
  await assertWithinIosMinimum(bundleDir, manifest, fresh.entryStaticAssets)
  if (
    fresh.catalogChunkCount > MOBILE_WEB_APP_BUNDLE_MAX_CATALOG_CHUNKS ||
    fresh.catalogBytes > MOBILE_WEB_APP_BUNDLE_MAX_CATALOG_BYTES
  ) {
    fail(
      `${String(fresh.catalogChunkCount)} locale catalog chunk(s) of ${String(fresh.catalogBytes)} bytes exceed ` +
        `the catalog allowance of ${String(MOBILE_WEB_APP_BUNDLE_MAX_CATALOG_CHUNKS)} chunks and ` +
        `${String(MOBILE_WEB_APP_BUNDLE_MAX_CATALOG_BYTES)} bytes`
    )
  }
  // buildId leaves the host's JSON catalogs out, so a stale copy shows only here.
  const hostCatalogsOf = (built) => JSON.stringify(built.catalogs ?? [])
  // Neither is in the build id, and a release signs what the screens may ask the phone for.
  const screensOf = ({ routes, app }) =>
    JSON.stringify([routes, app?.routes, app?.assets.map(({ path, sha256 }) => [path, sha256])])
  if (screensOf(fresh.manifest) !== screensOf(manifest)) {
    fail(`${bundleDir} is stale: its screens or their grants differ from a fresh build's`)
  }
  if (hostCatalogsOf(fresh.manifest) !== hostCatalogsOf(manifest)) {
    fail(
      `${bundleDir} is stale or the build is not reproducible: its host language catalogs differ from a fresh build's`
    )
  }
  const oversized = (manifest.catalogs ?? []).find(
    (catalog) => catalog.byteLength > MOBILE_WEB_APP_HOST_CATALOG_MAX_BYTES
  )
  if (oversized) {
    fail(
      `the ${oversized.locale} host catalog is ${String(oversized.byteLength)} bytes, over the ` +
        `host catalog budget of ${String(MOBILE_WEB_APP_HOST_CATALOG_MAX_BYTES)}`
    )
  }
  const onDemandBytes = assertOnDemandFits(await outfitSheetsOnDemand(manifest, bundleDir))
  const eagerBytes = mobileWebAppBundleBudgetBytes(manifest) - fresh.catalogBytes - onDemandBytes
  if (eagerBytes > MOBILE_WEB_APP_BUNDLE_MAX_EAGER_BYTES) {
    fail(
      `bundle excluding the approved fonts, locale catalogs and on-demand files is ${String(eagerBytes)} bytes, ` +
        `over the Phase C eager budget of ${String(MOBILE_WEB_APP_BUNDLE_MAX_EAGER_BYTES)}`
    )
  }
  const appBytes = (manifest.app?.assets ?? []).reduce(
    (total, asset) => total + asset.byteLength,
    0
  )
  if (appBytes > MOBILE_WEB_APP_BUNDLE_MAX_APP_BYTES) {
    fail(
      `the app's own screens add ${String(appBytes)} bytes, over their budget of ` +
        `${String(MOBILE_WEB_APP_BUNDLE_MAX_APP_BYTES)}`
    )
  }
  // Read chunk/entry bounds and image count from fresh verified build: they are not manifest fields, while buildId binds on-disk bytes.
  const releasedMaxAssets = await readMobileWebBundleMaxAssets()
  if (manifest.assets.length > releasedMaxAssets) {
    fail(
      `phones already released load at most ${String(releasedMaxAssets)} files and refuse a longer list whole; this build ` +
        `lists ${String(manifest.assets.length)}. Files only an app screen (MOBILE_WEB_APP_SCREENS) loads are not counted`
    )
  }
  const maxAssets = mobileWebAppBundleMaxAssets(
    fresh.routeKeys.length,
    fresh.imageCount,
    fresh.catalogChunkCount,
    fresh.appScriptCount
  )
  if (manifest.assets.length > maxAssets) {
    fail(
      `bundle has ${String(manifest.assets.length)} assets, over the Phase C budget of ` +
        `${String(maxAssets)} for ${String(fresh.routeKeys.length)} route(s) and ` +
        `${String(fresh.imageCount)} image(s)`
    )
  }
  const maxChunks = mobileWebAppBundleMaxChunks(fresh.routeKeys.length)
  if (fresh.chunkCount > maxChunks) {
    fail(
      `bundle is cut into ${String(fresh.chunkCount)} chunks, over the Phase C budget of ` +
        `${String(maxChunks)} for ${String(fresh.routeKeys.length)} route(s); ` +
        'measure-mobile-web-app-chunk-sweep.mjs re-measures MOBILE_WEB_APP_BUNDLE_SCRIPT_SWEEP'
    )
  }
  if (fresh.entryStaticBytes > MOBILE_WEB_APP_BUNDLE_MAX_ENTRY_BYTES) {
    fail(
      `${String(fresh.entryStaticBytes)} bytes load before the first route, over the Phase C ` +
        `budget of ${String(MOBILE_WEB_APP_BUNDLE_MAX_ENTRY_BYTES)}`
    )
  }
  return { ...manifest, catalogBytes: fresh.catalogBytes, eagerBytes, onDemandBytes, appBytes }
}

if (isDirectInvocation(import.meta.url, process.argv[1])) {
  try {
    const manifest = await verifyMobileWebAppBundle()
    console.log(
      `[verify-mobile-web-app-bundle] OK — ${String(manifest.assets.length)} asset(s), ` +
        `${String(manifest.totalBytes)} total bytes, ` +
        `${String(manifest.app?.assets.length ?? 0)} file(s) and ${String(manifest.appBytes)}/${String(MOBILE_WEB_APP_BUNDLE_MAX_APP_BYTES)} bytes for the app's own screens, ` +
        `${String(manifest.eagerBytes)}/${String(MOBILE_WEB_APP_BUNDLE_MAX_EAGER_BYTES)} eager bytes excluding the approved fonts, ` +
        `${String(manifest.onDemandBytes)}/${String(MOBILE_WEB_APP_BUNDLE_MAX_ON_DEMAND_BYTES)} on-demand bytes, ` +
        `${String(manifest.catalogBytes)}/${String(MOBILE_WEB_APP_BUNDLE_MAX_CATALOG_BYTES)} bytes of language catalogs, ` +
        `reproducible buildId ${manifest.buildId}`
    )
  } catch (error) {
    console.error(`[verify-mobile-web-app-bundle] ${error.message}`)
    process.exit(1)
  }
}
