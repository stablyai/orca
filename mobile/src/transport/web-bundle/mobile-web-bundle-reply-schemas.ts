import * as z from 'zod'
import {
  MOBILE_WEB_BUNDLE_CHUNK_BYTES,
  MOBILE_WEB_BUNDLE_PACK_FRAME_BYTES,
  MOBILE_WEB_BUNDLE_RANGE_BYTES,
  MOBILE_WEB_BUNDLE_RANGE_MAX_DATA_BASE64_LENGTH
} from '../../../../src/shared/mobile-web-bundle/bundle-rpc-contract'
import {
  computeMobileWebBundleId,
  MobileWebBundleAssetPathSchema,
  mobileWebBundleAssets,
  MOBILE_WEB_BUNDLE_MAX_ASSETS,
  MOBILE_WEB_BUNDLE_MAX_ASSET_BYTES,
  MOBILE_WEB_BUNDLE_MAX_ROUTE_GRANTS,
  MOBILE_WEB_BUNDLE_MAX_ROUTES,
  MOBILE_WEB_BUNDLE_MAX_SIGNATURES,
  MOBILE_WEB_BUNDLE_MAX_TOTAL_BYTES,
  SHA256_PATTERN
} from '../../../../src/shared/mobile-web-bundle/manifest-contract'

// Hoist reusable readers and accept added host fields; strict writer contracts must not become released-client compatibility gates.

// Bound base64 at the read boundary before oversized data reaches reassembly.
const MAX_DATA_BASE64_LENGTH = Math.ceil(MOBILE_WEB_BUNDLE_CHUNK_BYTES / 3) * 4 + 8

// Read added route/grant fields loosely; unknown grants affect that route rather than refusing the whole bundle.
// Build explicit published route pairs because BridgePageRouteGrantsSchema is strict.
const pageRouteSchema = z.looseObject({
  pathname: z.string().min(1).max(255),
  grants: z.array(z.string().min(1).max(64)).max(MOBILE_WEB_BUNDLE_MAX_ROUTE_GRANTS),
  optionalGrants: z
    .array(z.string().min(1).max(64))
    .max(MOBILE_WEB_BUNDLE_MAX_ROUTE_GRANTS)
    .optional(),
  // A value this build cannot read is no declaration, never a refused bundle.
  canOwnHostArea: z.boolean().optional().catch(undefined),
  canOwnHostAreaAcrossLayouts: z.boolean().optional().catch(undefined)
})

const assetSchema = z.looseObject({
  path: MobileWebBundleAssetPathSchema,
  sha256: z.string().regex(SHA256_PATTERN),
  byteLength: z.number().int().nonnegative().max(MOBILE_WEB_BUNDLE_MAX_ASSET_BYTES),
  contentType: z.string().min(1),
  // An unreadable length means no brotli copy, never a refused bundle; the reader also requires it under byteLength.
  brotliByteLength: z
    .number()
    .int()
    .nonnegative()
    .max(MOBILE_WEB_BUNDLE_MAX_ASSET_BYTES)
    .optional()
    .catch(undefined),
  // A kind this build cannot read is a plain asset, downloaded like any other.
  kind: z.string().optional().catch(undefined)
})

function assetBytes(manifest: Parameters<typeof mobileWebBundleAssets<{ byteLength: number }>>[0]) {
  return mobileWebBundleAssets(manifest).reduce((sum, asset) => sum + asset.byteLength, 0)
}

// Read unknown schema versions as numbers so compatibility can name the required update.
// Reuse this loose reader for cached manifests too; strict reloads would redownload on every added host field.
export const MobileWebBundleManifestReadSchema = z
  .looseObject({
    schemaVersion: z.number().int(),
    buildId: z.string().regex(SHA256_PATTERN),
    minCompatibleRuntimeProtocolVersion: z.number().int().nonnegative(),
    runtimeProtocolVersion: z.number().int().nonnegative(),
    pageVersion: z.number().int().nonnegative().optional(),
    // Only named in a crash report, so an odd one is dropped, not refused.
    desktopVersion: z.string().min(1).max(64).optional().catch(undefined),
    entrypoint: MobileWebBundleAssetPathSchema,
    totalBytes: z.number().int().nonnegative().max(MOBILE_WEB_BUNDLE_MAX_TOTAL_BYTES),
    assets: z.array(assetSchema).min(1).max(MOBILE_WEB_BUNDLE_MAX_ASSETS),
    routes: z.array(pageRouteSchema).max(MOBILE_WEB_BUNDLE_MAX_ROUTES).optional(),
    // Unreadable, these leave a build that draws no app screens; a computer's own screens don't need them.
    app: z
      .looseObject({
        assets: z.array(assetSchema).max(MOBILE_WEB_BUNDLE_MAX_ASSETS),
        routes: z.array(pageRouteSchema).max(MOBILE_WEB_BUNDLE_MAX_ROUTES)
      })
      .optional()
      .catch(undefined),
    signatures: z
      .array(z.looseObject({ version: z.number(), keyId: z.string(), signature: z.string() }))
      .max(MOBILE_WEB_BUNDLE_MAX_SIGNATURES)
      .optional()
      .catch(undefined)
  })
  // Too much for the phone together, the computer's own screens still open.
  .transform((manifest) =>
    manifest.app !== undefined && assetBytes(manifest) > MOBILE_WEB_BUNDLE_MAX_TOTAL_BYTES
      ? { ...manifest, app: undefined }
      : manifest
  )
  // Check allocation limits before content-id hashing to avoid hashing a manifest already known to be oversized.
  .superRefine((manifest, context) => {
    // Bound the sum of asset lengths, which drives buffer allocation; declared totalBytes is untrusted.
    if (assetBytes(manifest) > MOBILE_WEB_BUNDLE_MAX_TOTAL_BYTES) {
      context.addIssue({
        code: 'custom',
        path: ['assets'],
        message: 'assets sum to more than the contract total'
      })
      return
    }
    // Recompute the pure-JS content id before trusting a cached generation; Metro has no node:crypto.
    if (manifest.buildId !== computeMobileWebBundleId(manifest.assets)) {
      context.addIssue({
        code: 'custom',
        path: ['buildId'],
        message: 'buildId must be the content hash of the asset list'
      })
    }
  })

// Honor host-declared smaller chunks while capping them to the base64 boundary.
export const MobileWebBundleManifestReplySchema = z.looseObject({
  manifest: MobileWebBundleManifestReadSchema,
  chunkBytes: z.number().int().positive().max(MOBILE_WEB_BUNDLE_CHUNK_BYTES),
  // Treat unusable range grids as absent to preserve chunk fallback with older/newer hosts.
  rangeBytes: z
    .number()
    .int()
    .positive()
    .max(MOBILE_WEB_BUNDLE_RANGE_BYTES)
    .optional()
    .catch(undefined),
  // Absent on hosts without binary pack stream support; falls back to range/chunk reads.
  packFrameBytes: z
    .number()
    .int()
    .positive()
    .max(MOBILE_WEB_BUNDLE_PACK_FRAME_BYTES)
    .optional()
    .catch(undefined)
})

// Echo route/offset plus whole-asset identity so reassembly needs no second index and cannot misplace replies.
const windowHeaderFields = {
  buildId: z.string().regex(SHA256_PATTERN),
  path: MobileWebBundleAssetPathSchema,
  offset: z.number().int().nonnegative().max(MOBILE_WEB_BUNDLE_MAX_ASSET_BYTES),
  assetByteLength: z.number().int().nonnegative().max(MOBILE_WEB_BUNDLE_MAX_ASSET_BYTES),
  sha256: z.string().regex(SHA256_PATTERN),
  eof: z.boolean()
}

export const MobileWebBundleChunkReplySchema = z.looseObject({
  ...windowHeaderFields,
  dataBase64: z.string().max(MAX_DATA_BASE64_LENGTH)
})

// Read encoding as a string so the decoder can report an unknown encoding instead of an opaque shape error.
export const MobileWebBundleRangeReplySchema = z.looseObject({
  ...windowHeaderFields,
  encoding: z.string().min(1).max(32),
  dataBase64: z.string().max(MOBILE_WEB_BUNDLE_RANGE_MAX_DATA_BASE64_LENGTH)
})

// Windows of the brotli copy are its raw bytes; the header still names the inflated asset.
export const MobileWebBundleBrotliRangeReplySchema = z.looseObject({
  ...windowHeaderFields,
  dataBase64: z.string().max(MOBILE_WEB_BUNDLE_RANGE_MAX_DATA_BASE64_LENGTH)
})

export type MobileWebBundleManifestReply = z.output<typeof MobileWebBundleManifestReplySchema>
export type MobileWebBundleManifestRead = MobileWebBundleManifestReply['manifest']
export type MobileWebBundleAssetRead = MobileWebBundleManifestRead['assets'][number]

// What a computer's own screens need. Language-catalog chunks stay on the desktop: this shell grants the page
// hostCatalogs, and the page reads its one catalog over RPC. The app's own screens come only with an app page.
export function shellDownloadedAssets<Asset extends { readonly kind?: string }>(manifest: {
  readonly assets: readonly Asset[]
}): Asset[] {
  return manifest.assets.filter((asset) => asset.kind !== 'catalog')
}

export { mobileWebBundleAssets }
