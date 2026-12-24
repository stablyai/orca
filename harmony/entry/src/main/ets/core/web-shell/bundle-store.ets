import { fileIo as fs } from '@kit.CoreFileKit';
import { AppContext } from '../app/app-context';
import { RpcClient } from '../transport/rpc-client';
import { JsonObject, RpcResponse } from '../transport/rpc-types';
import {
  asJsonObject,
  getBoolean,
  getNumber,
  getObject,
  getString,
  getStringArray
} from '../util/json';
import { concatBytes, decodeCanonicalBase64, encodeBase64, toHex, utf8Encode } from '../util/bytes';
import { sha256 as digestSha256 } from '../crypto/crypto';

export const MOBILE_WEB_BUNDLE_SCHEMA_VERSION = 1;
export const MOBILE_WEB_PAGE_VERSION_FLOOR = 1;
export const MOBILE_WEB_BUNDLE_MAX_ASSETS = 256;
export const MOBILE_WEB_BUNDLE_MAX_TOTAL_BYTES = 32 * 1024 * 1024;
export const MOBILE_WEB_BUNDLE_MAX_ASSET_BYTES = 10 * 1024 * 1024;
export const MOBILE_WEB_BUNDLE_MAX_ROUTES = 64;
export const MOBILE_WEB_BUNDLE_CHUNK_BYTES = 48 * 1024;
export const MOBILE_WEB_BUNDLE_CAPABILITY = 'mobileWeb.bundle.v1';

const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const ASSET_PATH_PATTERN = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;
const ROUTE_PATHNAME_PATTERN = /^\/(?![/\\])[^?#\s]*$/;

export interface BundleAsset {
  path: string;
  sha256: string;
  byteLength: number;
  contentType: string;
  kind?: string;
  brotliByteLength?: number;
}

export interface BundleRoute {
  pathname: string;
  grants: string[];
  optionalGrants?: string[];
  canOwnHostArea?: boolean;
  canOwnHostAreaAcrossLayouts?: boolean;
}

export interface BundleCatalog {
  locale: string;
  path: string;
  sha256: string;
  byteLength: number;
}

export interface BundleManifest {
  schemaVersion: number;
  buildId: string;
  desktopVersion: string;
  minCompatibleRuntimeProtocolVersion: number;
  runtimeProtocolVersion: number;
  pageVersion: number;
  entrypoint: string;
  totalBytes: number;
  assets: BundleAsset[];
  routes?: BundleRoute[];
  catalogs?: BundleCatalog[];
}

export interface BundleFetchProgress {
  completedAssets: number;
  totalAssets: number;
}

export interface BundleInstallResult {
  manifest: BundleManifest;
  manifestJson: string;
  buildId: string;
  generationDir: string;
}

export interface ServedAsset {
  bytes: Uint8Array;
  contentType: string;
}

function joinPath(base: string, relative: string): string {
  if (base.endsWith('/')) {
    return base + relative;
  }
  return `${base}/${relative}`;
}

function safeHostSegment(hostId: string): string {
  let output = '';
  for (let index = 0; index < hostId.length; index++) {
    const char = hostId.charAt(index);
    const code = hostId.charCodeAt(index);
    if (
      (code >= 48 && code <= 57) ||
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      char === '-' ||
      char === '_'
    ) {
      output += char;
    } else {
      output += '_';
    }
  }
  return output.length > 0 ? output : 'host';
}

function isSafeAssetPath(path: string): boolean {
  if (path.length === 0 || path.length > 255 || !ASSET_PATH_PATTERN.test(path)) {
    return false;
  }
  const segments = path.split('/');
  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index];
    if (
      segment === '.' ||
      segment === '..' ||
      segment.endsWith('.') ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(segment)
    ) {
      return false;
    }
  }
  return true;
}

function parseAsset(raw: Object): BundleAsset | null {
  const map = asJsonObject(raw);
  if (map === null) {
    return null;
  }
  const path = getString(map, 'path');
  const hash = getString(map, 'sha256');
  const byteLength = getNumber(map, 'byteLength');
  const contentType = getString(map, 'contentType');
  if (
    path === null ||
    hash === null ||
    byteLength === null ||
    contentType === null ||
    !isSafeAssetPath(path) ||
    !SHA256_PATTERN.test(hash) ||
    byteLength < 0 ||
    byteLength > MOBILE_WEB_BUNDLE_MAX_ASSET_BYTES ||
    contentType.length === 0 ||
    contentType.length > 128
  ) {
    return null;
  }
  const asset: BundleAsset = {
    path: path,
    sha256: hash,
    byteLength: byteLength,
    contentType: contentType
  };
  const kind = getString(map, 'kind');
  if (kind === 'catalog') {
    asset.kind = 'catalog';
  }
  const brotliByteLength = getNumber(map, 'brotliByteLength');
  if (brotliByteLength !== null) {
    asset.brotliByteLength = brotliByteLength;
  }
  return asset;
}

function parseRoute(raw: Object): BundleRoute | null {
  const map = asJsonObject(raw);
  if (map === null) {
    return null;
  }
  const pathname = getString(map, 'pathname');
  const grants = getStringArray(map, 'grants');
  if (
    pathname === null ||
    grants === null ||
    pathname.length === 0 ||
    pathname.length > 255 ||
    !ROUTE_PATHNAME_PATTERN.test(pathname)
  ) {
    return null;
  }
  const route: BundleRoute = {
    pathname: pathname,
    grants: grants
  };
  const optionalGrants = getStringArray(map, 'optionalGrants');
  if (optionalGrants !== null) {
    route.optionalGrants = optionalGrants;
  }
  if (getBoolean(map, 'canOwnHostArea') === true) {
    route.canOwnHostArea = true;
  }
  if (getBoolean(map, 'canOwnHostAreaAcrossLayouts') === true) {
    route.canOwnHostAreaAcrossLayouts = true;
  }
  return route;
}

function parseCatalog(raw: Object): BundleCatalog | null {
  const map = asJsonObject(raw);
  if (map === null) {
    return null;
  }
  const locale = getString(map, 'locale');
  const path = getString(map, 'path');
  const hash = getString(map, 'sha256');
  const byteLength = getNumber(map, 'byteLength');
  if (
    locale === null ||
    path === null ||
    hash === null ||
    byteLength === null ||
    locale.length === 0 ||
    locale.length > 32 ||
    !isSafeAssetPath(path) ||
    !SHA256_PATTERN.test(hash) ||
    byteLength < 0 ||
    byteLength > MOBILE_WEB_BUNDLE_MAX_ASSET_BYTES
  ) {
    return null;
  }
  return { locale: locale, path: path, sha256: hash, byteLength: byteLength };
}

export function parseBundleManifest(raw: Object): BundleManifest | null {
  const map = asJsonObject(raw);
  if (map === null) {
    return null;
  }
  const schemaVersion = getNumber(map, 'schemaVersion');
  const buildId = getString(map, 'buildId');
  const desktopVersion = getString(map, 'desktopVersion');
  const minCompatible = getNumber(map, 'minCompatibleRuntimeProtocolVersion');
  const runtimeProtocol = getNumber(map, 'runtimeProtocolVersion');
  const pageVersion = getNumber(map, 'pageVersion');
  const entrypoint = getString(map, 'entrypoint');
  const totalBytes = getNumber(map, 'totalBytes');
  const assetsValue = map['assets'];
  if (
    schemaVersion !== MOBILE_WEB_BUNDLE_SCHEMA_VERSION ||
    buildId === null ||
    !SHA256_PATTERN.test(buildId) ||
    desktopVersion === null ||
    minCompatible === null ||
    runtimeProtocol === null ||
    pageVersion === null ||
    entrypoint === null ||
    entrypoint !== 'index.html' ||
    totalBytes === null ||
    totalBytes < 0 ||
    totalBytes > MOBILE_WEB_BUNDLE_MAX_TOTAL_BYTES ||
    !Array.isArray(assetsValue)
  ) {
    return null;
  }
  const rawAssets = assetsValue as Object[];
  if (rawAssets.length === 0 || rawAssets.length > MOBILE_WEB_BUNDLE_MAX_ASSETS) {
    return null;
  }
  const assets: BundleAsset[] = [];
  let sumBytes = 0;
  for (let index = 0; index < rawAssets.length; index++) {
    const asset = parseAsset(rawAssets[index]);
    if (asset === null) {
      return null;
    }
    assets.push(asset);
    sumBytes += asset.byteLength;
  }
  if (sumBytes > MOBILE_WEB_BUNDLE_MAX_TOTAL_BYTES) {
    return null;
  }
  const manifest: BundleManifest = {
    schemaVersion: schemaVersion,
    buildId: buildId,
    desktopVersion: desktopVersion,
    minCompatibleRuntimeProtocolVersion: minCompatible,
    runtimeProtocolVersion: runtimeProtocol,
    pageVersion: pageVersion,
    entrypoint: entrypoint,
    totalBytes: totalBytes,
    assets: assets
  };
  const routesValue = map['routes'];
  if (Array.isArray(routesValue)) {
    const rawRoutes = routesValue as Object[];
    if (rawRoutes.length > MOBILE_WEB_BUNDLE_MAX_ROUTES) {
      return null;
    }
    const routes: BundleRoute[] = [];
    for (let index = 0; index < rawRoutes.length; index++) {
      const route = parseRoute(rawRoutes[index]);
      if (route !== null) {
        routes.push(route);
      }
    }
    manifest.routes = routes;
  }
  const catalogsValue = map['catalogs'];
  if (Array.isArray(catalogsValue)) {
    const rawCatalogs = catalogsValue as Object[];
    if (rawCatalogs.length > 32) {
      return null;
    }
    const catalogs: BundleCatalog[] = [];
    for (let index = 0; index < rawCatalogs.length; index++) {
      const catalog = parseCatalog(rawCatalogs[index]);
      if (catalog !== null) {
        catalogs.push(catalog);
      }
    }
    manifest.catalogs = catalogs;
  }
  return manifest;
}

function existsDir(path: string): boolean {
  try {
    const stat = fs.statSync(path);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

function existsFile(path: string): boolean {
  try {
    const stat = fs.statSync(path);
    return !stat.isDirectory();
  } catch {
    return false;
  }
}

function ensureDir(path: string): void {
  if (existsDir(path)) {
    return;
  }
  fs.mkdirSync(path, true);
}

function ensureParentDir(filePath: string): void {
  const slashIndex = filePath.lastIndexOf('/');
  if (slashIndex > 0) {
    ensureDir(filePath.slice(0, slashIndex));
  }
}

function readFileBytes(path: string): Uint8Array | null {
  try {
    const stat = fs.statSync(path);
    if (stat.isDirectory()) {
      return null;
    }
    const size = stat.size;
    if (size < 0 || size > MOBILE_WEB_BUNDLE_MAX_ASSET_BYTES) {
      return null;
    }
    const file = fs.openSync(path, fs.OpenMode.READ_ONLY);
    try {
      const buffer = new ArrayBuffer(size);
      let total = 0;
      while (total < size) {
        const remaining = size - total;
        const chunk = new ArrayBuffer(remaining);
        const read = fs.readSync(file.fd, chunk, { offset: total, length: remaining });
        if (read <= 0) {
          break;
        }
        new Uint8Array(buffer).set(new Uint8Array(chunk, 0, read), total);
        total += read;
      }
      if (total !== size) {
        return null;
      }
      return new Uint8Array(buffer);
    } finally {
      fs.closeSync(file);
    }
  } catch {
    return null;
  }
}

function writeFileBytes(path: string, bytes: Uint8Array): void {
  ensureParentDir(path);
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  const file = fs.openSync(
    path,
    fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC
  );
  try {
    fs.writeSync(file.fd, buffer);
  } finally {
    fs.closeSync(file);
  }
}

function fileMatchesAsset(path: string, asset: BundleAsset): boolean {
  if (!existsFile(path)) {
    return false;
  }
  const bytes = readFileBytes(path);
  if (bytes === null || bytes.byteLength !== asset.byteLength) {
    return false;
  }
  return toHex(digestSha256(bytes)) === asset.sha256;
}

async function fetchAsset(
  client: RpcClient,
  buildId: string,
  asset: BundleAsset,
  chunkBytes: number
): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let offset = 0;
  let total = 0;
  for (let guard = 0; guard < 4096; guard++) {
    const params: JsonObject = {};
    params['buildId'] = buildId;
    params['path'] = asset.path;
    params['offset'] = offset;
    const reply: RpcResponse = await client.request('mobileWeb.bundle.chunk', params, {
      timeoutMs: 30000
    });
    if (!reply.ok) {
      const detail =
        reply.error !== undefined ? `${reply.error.code}: ${reply.error.message}` : 'unknown error';
      throw new Error(`bundle chunk failed for ${asset.path}: ${detail}`);
    }
    const map = asJsonObject(reply.result);
    if (map === null) {
      throw new Error(`bundle chunk reply missing for ${asset.path}`);
    }
    const dataBase64 = getString(map, 'dataBase64');
    const hash = getString(map, 'sha256');
    const assetLength = getNumber(map, 'assetByteLength');
    const replyOffset = getNumber(map, 'offset');
    const eof = getBoolean(map, 'eof');
    if (
      dataBase64 === null ||
      hash !== asset.sha256 ||
      assetLength !== asset.byteLength ||
      replyOffset !== offset ||
      eof === null
    ) {
      throw new Error(`bundle chunk reply mismatch for ${asset.path}`);
    }
    const bytes = decodeCanonicalBase64(dataBase64);
    if (bytes === null || bytes.length === 0) {
      throw new Error(`bundle chunk data invalid for ${asset.path}`);
    }
    parts.push(bytes);
    total += bytes.length;
    offset += bytes.length;
    if (total > asset.byteLength) {
      throw new Error(`bundle asset overflow for ${asset.path}`);
    }
    if (eof) {
      break;
    }
  }
  const combined = concatBytes(parts);
  if (combined.byteLength !== asset.byteLength) {
    throw new Error(`bundle asset length mismatch for ${asset.path}`);
  }
  if (toHex(digestSha256(combined)) !== asset.sha256) {
    throw new Error(`bundle asset hash mismatch for ${asset.path}`);
  }
  return combined;
}

export async function fetchAndStoreBundle(
  client: RpcClient,
  hostId: string,
  onProgress?: (progress: BundleFetchProgress) => void
): Promise<BundleInstallResult> {
  const reply = await client.request('mobileWeb.bundle.manifest', undefined, { timeoutMs: 15000 });
  if (!reply.ok) {
    const detail =
      reply.error !== undefined ? `${reply.error.code}: ${reply.error.message}` : 'unknown error';
    throw new Error(`无法读取宿主界面清单：${detail}`);
  }
  const resultMap = asJsonObject(reply.result);
  if (resultMap === null) {
    throw new Error('宿主界面清单为空。');
  }
  const manifestRaw = resultMap['manifest'];
  if (manifestRaw === undefined || manifestRaw === null) {
    throw new Error('宿主端未提供移动 Web Bundle。');
  }
  const manifest = parseBundleManifest(manifestRaw);
  if (manifest === null) {
    throw new Error('宿主界面清单校验失败。');
  }
  const manifestJson = JSON.stringify(manifestRaw);
  const advertisedChunkBytes = getNumber(resultMap, 'chunkBytes');
  const chunkBytes =
    advertisedChunkBytes !== null && advertisedChunkBytes > 0
      ? advertisedChunkBytes
      : MOBILE_WEB_BUNDLE_CHUNK_BYTES;
  const generationDir = joinPath(
    joinPath(joinPath(AppContext.filesDir(), 'web-bundles'), safeHostSegment(hostId)),
    manifest.buildId
  );
  ensureDir(generationDir);

  const assets: BundleAsset[] = [];
  for (let index = 0; index < manifest.assets.length; index++) {
    const asset = manifest.assets[index];
    if (asset.kind !== 'catalog') {
      assets.push(asset);
    }
  }
  let completed = 0;
  let nextIndex = 0;
  const totalAssets = assets.length;
  if (onProgress !== undefined) {
    onProgress({ completedAssets: 0, totalAssets: totalAssets });
  }
  const worker = async (): Promise<void> => {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= assets.length) {
        return;
      }
      const asset = assets[index];
      const target = joinPath(generationDir, asset.path);
      if (!fileMatchesAsset(target, asset)) {
        const bytes = await fetchAsset(client, manifest.buildId, asset, chunkBytes);
        writeFileBytes(target, bytes);
      }
      completed += 1;
      if (onProgress !== undefined) {
        onProgress({ completedAssets: completed, totalAssets: totalAssets });
      }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  const manifestPath = joinPath(generationDir, 'manifest.json');
  const existingManifest = readFileBytes(manifestPath);
  const encodedManifest = utf8Encode(manifestJson);
  if (
    existingManifest === null ||
    toHex(digestSha256(existingManifest)) !== toHex(digestSha256(encodedManifest))
  ) {
    writeFileBytes(manifestPath, encodedManifest);
  }
  return {
    manifest: manifest,
    manifestJson: manifestJson,
    buildId: manifest.buildId,
    generationDir: generationDir
  };
}

export class GenerationStore {
  readonly generationDir: string;
  readonly manifest: BundleManifest;
  private readonly manifestJson: string;
  private readonly assetsByPath: Map<string, BundleAsset> = new Map();

  constructor(generationDir: string, manifest: BundleManifest, manifestJson: string) {
    this.generationDir = generationDir;
    this.manifest = manifest;
    this.manifestJson = manifestJson;
    for (let index = 0; index < manifest.assets.length; index++) {
      const asset = manifest.assets[index];
      if (asset.kind !== 'catalog') {
        this.assetsByPath.set(asset.path, asset);
      }
    }
  }

  readManifestJson(): string {
    return this.manifestJson;
  }

  servePath(path: string): ServedAsset | null {
    if (path === '/' || path.length === 0) {
      return this.servePath(this.manifest.entrypoint);
    }
    if (path === '/manifest.json' || path === 'manifest.json') {
      return {
        bytes: utf8Encode(this.manifestJson),
        contentType: 'application/json; charset=utf-8'
      };
    }
    let key = path;
    if (key.startsWith('/')) {
      key = key.slice(1);
    }
    if (key === 'index.html') {
      const entryBytes = readFileBytes(joinPath(this.generationDir, key));
      if (entryBytes === null) {
        return null;
      }
      const entryAsset = this.assetsByPath.get(key);
      return {
        bytes: entryBytes,
        contentType: entryAsset !== undefined ? entryAsset.contentType : 'text/html; charset=utf-8'
      };
    }
    const asset = this.assetsByPath.get(key);
    if (asset === undefined) {
      return null;
    }
    const bytes = readFileBytes(joinPath(this.generationDir, asset.path));
    if (bytes === null) {
      return null;
    }
    return { bytes: bytes, contentType: asset.contentType };
  }
}

export function encodeManifestForTest(manifest: BundleManifest): string {
  return encodeBase64(utf8Encode(JSON.stringify(manifest)));
}

export function hostHasBundleCapability(capabilities: string[]): boolean {
  return capabilities.some((capability: string) => capability === MOBILE_WEB_BUNDLE_CAPABILITY);
}

export function sha256Hex(bytes: Uint8Array): string {
  return toHex(digestSha256(bytes));
}
