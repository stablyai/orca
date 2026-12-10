#!/usr/bin/env node

// Durable Cloudflare R2 cache for verified SignPath-signed Windows inner PEs.
// Keyed by `<sha256-of-unsigned-PE><ext>` under a private prefix/bucket (never the public orca-downloads bucket).
// Every cache error degrades cleanly to a cache miss so releases fall back to normal SignPath signing.

import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { collectInnerSigningCacheKeys } from './windows-inner-signing-batch.mjs'
import {
  computeAttemptDeadlineMs,
  createSigV4Headers,
  downloadSingleR2Object,
  uploadSingleR2Object
} from './windows-signed-pe-r2-http.mjs'

export { computeAttemptDeadlineMs, createSigV4Headers }

export const DEFAULT_CLOUDFLARE_ACCOUNT_ID = '57e6ddd3bb755dbf8e8dc7ff557e9014'
export const DEFAULT_R2_PE_CACHE_BUCKET = 'orca-signpath-pe-cache'
export const DEFAULT_R2_PE_CACHE_PREFIX = 'signpath-signed-pe-v1'
export const FORBIDDEN_PUBLIC_BUCKETS = new Set(['orca-downloads'])

const VALID_CACHE_KEY = /^[0-9a-f]{64}\.(exe|dll|node)$/
const VALID_BUCKET_NAME = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/
const DEFAULT_CONCURRENCY = 4
const DEFAULT_MAX_ATTEMPTS = 3
const DEFAULT_INACTIVITY_TIMEOUT_MS = 60_000
const DEFAULT_ATTEMPT_DEADLINE_MS = 180_000

export function isValidCacheKey(key) {
  return typeof key === 'string' && VALID_CACHE_KEY.test(key)
}

// Dedicated bucket-scoped credentials only (never fall back to shared R2_ACCESS_KEY_ID).
export function resolveR2CacheConfig(env = process.env, { mode = 'read' } = {}) {
  const readKey = env.SIGNPATH_PE_CACHE_R2_READ_ACCESS_KEY_ID?.trim() || ''
  const readSecret = env.SIGNPATH_PE_CACHE_R2_READ_SECRET_ACCESS_KEY?.trim() || ''
  const writeKey = env.SIGNPATH_PE_CACHE_R2_ACCESS_KEY_ID?.trim() || ''
  const writeSecret = env.SIGNPATH_PE_CACHE_R2_SECRET_ACCESS_KEY?.trim() || ''

  let accessKeyId = ''
  let secretAccessKey = ''
  let credentialSource = 'none'
  if (mode === 'read') {
    if (readKey || readSecret) {
      if (!readKey || !readSecret) {
        return {
          ok: false,
          reason:
            'Incomplete SIGNPATH_PE_CACHE_R2_READ_ACCESS_KEY_ID / SIGNPATH_PE_CACHE_R2_READ_SECRET_ACCESS_KEY pair'
        }
      }
      accessKeyId = readKey
      secretAccessKey = readSecret
      credentialSource = 'read'
    } else if (writeKey || writeSecret) {
      accessKeyId = writeKey
      secretAccessKey = writeSecret
      credentialSource = 'write'
    }
  } else {
    accessKeyId = writeKey
    secretAccessKey = writeSecret
    credentialSource = writeKey && writeSecret ? 'write' : 'none'
  }

  const bucket = (
    env.R2_PE_CACHE_BUCKET?.trim() ||
    env.ORCA_SIGNPATH_PE_CACHE_R2_BUCKET?.trim() ||
    DEFAULT_R2_PE_CACHE_BUCKET
  ).replace(/^\/+|\/+$/g, '')
  const prefix = (env.R2_PE_CACHE_PREFIX?.trim() || DEFAULT_R2_PE_CACHE_PREFIX).replace(
    /^\/+|\/+$/g,
    ''
  )
  const accountId = env.CLOUDFLARE_ACCOUNT_ID?.trim() || DEFAULT_CLOUDFLARE_ACCOUNT_ID
  const endpointRaw = (
    env.R2_ENDPOINT?.trim() || `https://${accountId}.r2.cloudflarestorage.com`
  ).replace(/\/+$/, '')

  if (!accessKeyId || !secretAccessKey) {
    const expected =
      mode === 'read'
        ? 'SIGNPATH_PE_CACHE_R2_READ_* or SIGNPATH_PE_CACHE_R2_*'
        : 'SIGNPATH_PE_CACHE_R2_*'
    return { ok: false, reason: `Dedicated R2 cache credentials (${expected}) are not configured` }
  }
  if (!bucket || FORBIDDEN_PUBLIC_BUCKETS.has(bucket.toLowerCase())) {
    return {
      ok: false,
      reason: `Refusing to use public or empty R2 bucket "${bucket}" for signed PE cache`
    }
  }
  if (!VALID_BUCKET_NAME.test(bucket)) {
    return { ok: false, reason: `Invalid R2 bucket name "${bucket}"` }
  }
  if (
    !prefix ||
    prefix.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')
  ) {
    return { ok: false, reason: `Invalid R2 cache prefix "${prefix}"` }
  }
  let parsedEndpoint
  let basePathSegments
  try {
    parsedEndpoint = new URL(endpointRaw)
    basePathSegments = parsedEndpoint.pathname
      .split('/')
      .filter(Boolean)
      .map((segment) => decodeURIComponent(segment))
  } catch {
    return { ok: false, reason: 'Invalid R2 endpoint URL' }
  }
  const allowInsecureHttp = env.R2_PE_CACHE_ALLOW_INSECURE_HTTP === '1'
  if (
    parsedEndpoint.protocol !== 'https:' &&
    !(allowInsecureHttp && parsedEndpoint.protocol === 'http:')
  ) {
    return {
      ok: false,
      reason: `Unsupported R2 endpoint protocol "${parsedEndpoint.protocol}" (https: required)`
    }
  }
  return {
    ok: true,
    accessKeyId,
    secretAccessKey,
    credentialSource,
    bucket,
    prefix,
    endpoint: parsedEndpoint.origin,
    basePathSegments
  }
}

async function runPool(items, concurrency, worker) {
  let index = 0
  let aborted = false
  const results = Array.from({ length: items.length })
  async function next() {
    while (!aborted) {
      const current = index
      index += 1
      if (current >= items.length) {
        return
      }
      const res = await worker(items[current], current)
      results[current] = res
      if (res?.status === 'fatal') {
        aborted = true
        return
      }
    }
  }
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, () => next())
  await Promise.all(runners)
  return results.filter(Boolean)
}

/**
 * Restores cached signed PEs for the unsigned files staged in `inputDir` from Cloudflare R2.
 * Never throws on cache/network errors; falls back to misses so SignPath signs normally.
 */
export async function restoreSignedPeCacheFromR2({
  inputDir,
  cacheDir,
  arches = ['x64', 'arm64'],
  env = process.env,
  concurrency = DEFAULT_CONCURRENCY,
  timeoutMs = DEFAULT_INACTIVITY_TIMEOUT_MS,
  attemptDeadlineMs = DEFAULT_ATTEMPT_DEADLINE_MS,
  maxAttempts = DEFAULT_MAX_ATTEMPTS,
  logger = console
}) {
  const config = resolveR2CacheConfig(env, { mode: 'read' })
  if (!config.ok) {
    logger.warn(`[windows-signed-pe-r2-cache] Skipping R2 restore: ${config.reason}`)
    return {
      skipped: true,
      reason: config.reason,
      requested: 0,
      hits: 0,
      misses: 0,
      errors: 0,
      bytes: 0
    }
  }

  try {
    mkdirSync(cacheDir, { recursive: true })
  } catch (error) {
    logger.warn(
      `[windows-signed-pe-r2-cache] Could not prepare cache directory ${cacheDir}: ${error.message}`
    )
    return {
      skipped: true,
      reason: error.message,
      requested: 0,
      hits: 0,
      misses: 0,
      errors: 1,
      bytes: 0
    }
  }

  let keys
  try {
    keys = collectInnerSigningCacheKeys({ inputDir, arches }).filter(isValidCacheKey)
  } catch (error) {
    logger.warn(`[windows-signed-pe-r2-cache] Could not enumerate cache keys: ${error.message}`)
    return {
      skipped: true,
      reason: error.message,
      requested: 0,
      hits: 0,
      misses: 0,
      errors: 1,
      bytes: 0
    }
  }

  const results = await runPool(keys, concurrency, (cacheKey) =>
    downloadSingleR2Object({
      config,
      cacheKey,
      cacheDir,
      timeoutMs,
      attemptDeadlineMs,
      maxAttempts
    })
  )

  let hits = 0
  let misses = 0
  let errors = 0
  let bytes = 0
  let fatalMessage = null
  for (const res of results) {
    if (res.status === 'hit') {
      hits += 1
      bytes += res.bytes
    } else if (res.status === 'miss') {
      misses += 1
    } else {
      errors += 1
      if (res.status === 'fatal' && fatalMessage === null) {
        fatalMessage = res.message
      } else {
        logger.warn(`[windows-signed-pe-r2-cache] ${res.message}`)
      }
    }
  }
  if (fatalMessage) {
    logger.warn(
      `[windows-signed-pe-r2-cache] Aborted R2 restore (falling back to cache miss): ${fatalMessage}`
    )
  }
  return { skipped: false, requested: keys.length, hits, misses, errors, bytes, fatalMessage }
}

/**
 * Uploads verified newly-signed PE cache entries to Cloudflare R2.
 * Requires explicit `R2_PE_CACHE_ALLOW_WRITE=1` so only the protected release path can populate the cache.
 */
export async function uploadSignedPeCacheToR2({
  cacheDir,
  verifiedListPath,
  manifestPath,
  env = process.env,
  concurrency = DEFAULT_CONCURRENCY,
  timeoutMs = DEFAULT_INACTIVITY_TIMEOUT_MS,
  attemptDeadlineMs = DEFAULT_ATTEMPT_DEADLINE_MS,
  maxAttempts = DEFAULT_MAX_ATTEMPTS,
  logger = console
}) {
  if (env.R2_PE_CACHE_ALLOW_WRITE !== '1') {
    const reason = 'R2_PE_CACHE_ALLOW_WRITE=1 is required to write to the signed PE cache'
    logger.warn(`[windows-signed-pe-r2-cache] Skipping R2 upload: ${reason}`)
    return { skipped: true, reason, attempted: 0, uploaded: 0, errors: 0, bytes: 0 }
  }

  const config = resolveR2CacheConfig(env, { mode: 'write' })
  if (!config.ok) {
    logger.warn(`[windows-signed-pe-r2-cache] Skipping R2 upload: ${config.reason}`)
    return { skipped: true, reason: config.reason, attempted: 0, uploaded: 0, errors: 0, bytes: 0 }
  }

  const keySet = new Set()
  if (verifiedListPath && existsSync(verifiedListPath)) {
    for (const line of readFileSync(verifiedListPath, 'utf8').split(/\r?\n/)) {
      const trimmed = line.trim()
      if (isValidCacheKey(trimmed)) {
        keySet.add(trimmed)
      }
    }
  } else if (manifestPath && existsSync(manifestPath)) {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    for (const archEntries of Object.values(manifest.entries ?? {})) {
      for (const entry of Object.values(archEntries ?? {})) {
        if (entry?.source === 'signed' && isValidCacheKey(entry.cacheFile)) {
          keySet.add(entry.cacheFile)
        }
      }
    }
  }

  const keysToUpload = [...keySet].sort().filter((cacheKey) => existsSync(join(cacheDir, cacheKey)))

  const results = await runPool(keysToUpload, concurrency, (cacheKey) =>
    uploadSingleR2Object({
      config,
      cacheKey,
      filePath: join(cacheDir, cacheKey),
      timeoutMs,
      attemptDeadlineMs,
      maxAttempts
    })
  )

  let uploaded = 0
  let errors = 0
  let bytes = 0
  let fatalMessage = null
  for (const res of results) {
    if (res.status === 'uploaded') {
      uploaded += 1
      bytes += res.bytes
    } else {
      errors += 1
      if (res.status === 'fatal' && fatalMessage === null) {
        fatalMessage = res.message
      } else {
        logger.warn(`[windows-signed-pe-r2-cache] ${res.message}`)
      }
    }
  }
  if (fatalMessage) {
    logger.warn(`[windows-signed-pe-r2-cache] Aborted R2 upload: ${fatalMessage}`)
  }
  return { skipped: false, attempted: keysToUpload.length, uploaded, errors, bytes, fatalMessage }
}

const isCliInvocation =
  Boolean(process.argv[1]) &&
  realpathSync(import.meta.filename) === realpathSync(resolve(process.argv[1]))

function parseCliOptions(rawArgs) {
  const positional = []
  let summaryJsonPath = null
  for (let i = 0; i < rawArgs.length; i += 1) {
    if (rawArgs[i] === '--summary-json') {
      summaryJsonPath = rawArgs[i + 1] ?? null
      i += 1
      continue
    }
    positional.push(rawArgs[i])
  }
  return { positional, summaryJsonPath }
}

if (isCliInvocation) {
  const [command, ...rawArgs] = process.argv.slice(2)
  const { positional, summaryJsonPath } = parseCliOptions(rawArgs)
  if (command === 'restore') {
    const [inputDir, cacheDir] = positional
    if (!inputDir || !cacheDir) {
      process.stderr.write(
        'Usage: windows-signed-pe-r2-cache.mjs restore <inputDir> <cacheDir> [--summary-json <path>]\n'
      )
      process.exit(2)
    }
    const summary = await restoreSignedPeCacheFromR2({
      inputDir: resolve(inputDir),
      cacheDir: resolve(cacheDir)
    })
    if (summaryJsonPath) {
      writeFileSync(resolve(summaryJsonPath), `${JSON.stringify(summary, null, 2)}\n`, 'utf8')
    }
    if (summary.skipped || summary.fatalMessage || summary.errors > 0) {
      const detail =
        summary.reason || summary.fatalMessage || `${summary.errors} object restore error(s)`
      console.log(
        `::warning::Windows signed PE R2 cache restore degraded (${detail}); falling back to GitHub Actions cache / SignPath signing.`
      )
    }
    console.log(
      `[windows-signed-pe-r2-cache] restore: ${summary.hits}/${summary.requested} hit(s) ` +
        `(${(summary.bytes / (1024 * 1024)).toFixed(2)} MiB), ${summary.misses} miss(es), ${summary.errors} error(s)`
    )
  } else if (command === 'upload') {
    const [cacheDir, listOrManifestPath] = positional
    if (!cacheDir || !listOrManifestPath) {
      process.stderr.write(
        'Usage: windows-signed-pe-r2-cache.mjs upload <cacheDir> <verifiedListOrManifestPath> [--summary-json <path>]\n'
      )
      process.exit(2)
    }
    const resolvedPath = resolve(listOrManifestPath)
    const isJson = resolvedPath.toLowerCase().endsWith('.json')
    const summary = await uploadSignedPeCacheToR2({
      cacheDir: resolve(cacheDir),
      verifiedListPath: isJson ? undefined : resolvedPath,
      manifestPath: isJson ? resolvedPath : undefined
    })
    if (summaryJsonPath) {
      writeFileSync(resolve(summaryJsonPath), `${JSON.stringify(summary, null, 2)}\n`, 'utf8')
    }
    if (summary.skipped || summary.fatalMessage || summary.errors > 0) {
      const detail =
        summary.reason || summary.fatalMessage || `${summary.errors} object upload error(s)`
      console.log(`::warning::Windows signed PE R2 cache upload degraded (${detail}).`)
    }
    console.log(
      `[windows-signed-pe-r2-cache] upload: ${summary.uploaded}/${summary.attempted} uploaded ` +
        `(${(summary.bytes / (1024 * 1024)).toFixed(2)} MiB), ${summary.errors} error(s)`
    )
  } else {
    process.stderr.write('Usage: windows-signed-pe-r2-cache.mjs <restore|upload> ...\n')
    process.exit(2)
  }
}
