#!/usr/bin/env node

// Durable Cloudflare R2 cache for verified SignPath-signed Windows inner PEs.
// Keyed by `<sha256-of-unsigned-PE><ext>` under a private prefix/bucket (never the public orca-downloads bucket).
// Every cache error degrades cleanly to a cache miss so releases fall back to normal SignPath signing.

import { createHash, createHmac, randomBytes } from 'node:crypto'
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync
} from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { collectInnerSigningCacheKeys } from './windows-inner-signing-batch.mjs'

export const DEFAULT_CLOUDFLARE_ACCOUNT_ID = '57e6ddd3bb755dbf8e8dc7ff557e9014'
export const DEFAULT_R2_PE_CACHE_BUCKET = 'orca-signpath-pe-cache'
export const DEFAULT_R2_PE_CACHE_PREFIX = 'signpath-signed-pe-v1'
export const FORBIDDEN_PUBLIC_BUCKETS = new Set(['orca-downloads'])

const VALID_CACHE_KEY = /^[0-9a-f]{64}\.(exe|dll|node)$/
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
const DEFAULT_CONCURRENCY = 4
const DEFAULT_MAX_ATTEMPTS = 3
const DEFAULT_TIMEOUT_MS = 120_000

function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex')
}

function hmac(key, data) {
  return createHmac('sha256', key).update(data).digest()
}

function encodeRfc3986Segment(segment) {
  return encodeURIComponent(segment).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  )
}

function encodeCanonicalPath(pathname) {
  return pathname
    .split('/')
    .map((segment) => encodeRfc3986Segment(segment))
    .join('/')
}

export function isValidCacheKey(key) {
  return typeof key === 'string' && VALID_CACHE_KEY.test(key)
}

export function resolveR2CacheConfig(env = process.env) {
  const accessKeyId =
    env.SIGNPATH_PE_CACHE_R2_ACCESS_KEY_ID?.trim() || env.R2_ACCESS_KEY_ID?.trim() || ''
  const secretAccessKey =
    env.SIGNPATH_PE_CACHE_R2_SECRET_ACCESS_KEY?.trim() || env.R2_SECRET_ACCESS_KEY?.trim() || ''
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
  const endpoint = (
    env.R2_ENDPOINT?.trim() || `https://${accountId}.r2.cloudflarestorage.com`
  ).replace(/\/+$/, '')

  if (!accessKeyId || !secretAccessKey) {
    return { ok: false, reason: 'R2 credentials are not configured' }
  }
  if (!bucket || FORBIDDEN_PUBLIC_BUCKETS.has(bucket.toLowerCase())) {
    return {
      ok: false,
      reason: `Refusing to use public or empty R2 bucket "${bucket}" for signed PE cache`
    }
  }
  if (!prefix || prefix.includes('..')) {
    return { ok: false, reason: `Invalid R2 cache prefix "${prefix}"` }
  }
  return { ok: true, accessKeyId, secretAccessKey, bucket, prefix, endpoint }
}

export function createSigV4Headers({
  method,
  url,
  accessKeyId,
  secretAccessKey,
  payloadHash,
  region = 'auto',
  service = 's3',
  now = new Date()
}) {
  const iso = now.toISOString().replace(/[:-]|\.\d{3}/g, '')
  const amzDate = iso
  const dateStamp = iso.slice(0, 8)
  const canonicalUri = encodeCanonicalPath(url.pathname)
  const canonicalQuerystring = ''
  const canonicalHeaders =
    `host:${url.host}\n` + `x-amz-content-sha256:${payloadHash}\n` + `x-amz-date:${amzDate}\n`
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date'
  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQuerystring,
    canonicalHeaders,
    signedHeaders,
    payloadHash
  ].join('\n')
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest)
  ].join('\n')
  const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp)
  const kRegion = hmac(kDate, region)
  const kService = hmac(kRegion, service)
  const kSigning = hmac(kService, 'aws4_request')
  const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex')

  return {
    Host: url.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
    Authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
  }
}

function buildObjectUrl(config, cacheKey) {
  return new URL(`${config.endpoint}/${config.bucket}/${config.prefix}/${cacheKey}`)
}

function readSmallErrorBody(res, maxBytes = 4096) {
  return new Promise((resolveBody) => {
    const chunks = []
    let total = 0
    res.on('data', (chunk) => {
      if (total < maxBytes) {
        chunks.push(chunk)
        total += chunk.length
      }
    })
    res.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')))
    res.on('error', () => resolveBody(''))
  })
}

function isFatalR2Error(statusCode, body) {
  if (statusCode === 401 || statusCode === 403) {
    return true
  }
  if (statusCode === 404 && /<Code>NoSuchBucket<\/Code>/i.test(body)) {
    return true
  }
  return false
}

async function sleep(ms) {
  await new Promise((r) => setTimeout(r, ms))
}

function requestTransport(url) {
  return url.protocol === 'http:' ? http : https
}

async function hashFileStreaming(filePath) {
  const hash = createHash('sha256')
  await new Promise((resolveHash, rejectHash) => {
    const stream = createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', resolveHash)
    stream.on('error', rejectHash)
  })
  return hash.digest('hex')
}

async function downloadSingleObject({ config, cacheKey, cacheDir, timeoutMs, maxAttempts }) {
  const url = buildObjectUrl(config, cacheKey)
  const destPath = join(cacheDir, cacheKey)
  const transport = requestTransport(url)

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const tmpPath = join(
      cacheDir,
      `.${cacheKey}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
    )
    try {
      const headers = createSigV4Headers({
        method: 'GET',
        url,
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
        payloadHash: EMPTY_SHA256
      })

      const result = await new Promise((resolveReq, rejectReq) => {
        const req = transport.request(
          url,
          { method: 'GET', headers, timeout: timeoutMs },
          (res) => {
            const statusCode = res.statusCode ?? 0
            if (statusCode === 200) {
              const expectedLength = res.headers['content-length']
                ? Number(res.headers['content-length'])
                : null
              let receivedBytes = 0
              res.on('data', (chunk) => {
                receivedBytes += chunk.length
              })
              const out = createWriteStream(tmpPath)
              pipeline(res, out)
                .then(() => {
                  if (
                    expectedLength !== null &&
                    Number.isFinite(expectedLength) &&
                    receivedBytes !== expectedLength
                  ) {
                    rejectReq(
                      new Error(
                        `Truncated R2 response for ${cacheKey}: ${receivedBytes}/${expectedLength}`
                      )
                    )
                    return
                  }
                  renameSync(tmpPath, destPath)
                  resolveReq({ status: 'hit', bytes: receivedBytes })
                })
                .catch(rejectReq)
              return
            }
            readSmallErrorBody(res).then((body) => {
              if (isFatalR2Error(statusCode, body)) {
                resolveReq({
                  status: 'fatal',
                  message: `R2 GET ${cacheKey} failed with HTTP ${statusCode}: ${body.trim().slice(0, 200)}`
                })
                return
              }
              if (statusCode === 404) {
                resolveReq({ status: 'miss' })
                return
              }
              rejectReq(
                new Error(
                  `R2 GET ${cacheKey} returned HTTP ${statusCode}: ${body.trim().slice(0, 200)}`
                )
              )
            })
          }
        )
        req.on('timeout', () => {
          req.destroy(new Error(`R2 GET ${cacheKey} timed out after ${timeoutMs}ms`))
        })
        req.on('error', rejectReq)
        req.end()
      })

      if (result.status !== 'hit') {
        rmSync(tmpPath, { force: true })
      }
      return result
    } catch (error) {
      rmSync(tmpPath, { force: true })
      if (attempt === maxAttempts) {
        return { status: 'error', message: error.message }
      }
      await sleep(attempt * 500)
    }
  }
  return { status: 'error', message: `R2 GET ${cacheKey} exhausted retries` }
}

async function uploadSingleObject({ config, cacheKey, filePath, timeoutMs, maxAttempts }) {
  const url = buildObjectUrl(config, cacheKey)
  const transport = requestTransport(url)
  const stats = statSync(filePath)
  const payloadHash = await hashFileStreaming(filePath)

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const headers = {
        ...createSigV4Headers({
          method: 'PUT',
          url,
          accessKeyId: config.accessKeyId,
          secretAccessKey: config.secretAccessKey,
          payloadHash
        }),
        'Content-Length': String(stats.size),
        'Content-Type': 'application/octet-stream'
      }

      const result = await new Promise((resolveReq, rejectReq) => {
        const req = transport.request(
          url,
          { method: 'PUT', headers, timeout: timeoutMs },
          (res) => {
            const statusCode = res.statusCode ?? 0
            readSmallErrorBody(res).then((body) => {
              if (statusCode >= 200 && statusCode < 300) {
                resolveReq({ status: 'uploaded', bytes: stats.size })
                return
              }
              if (isFatalR2Error(statusCode, body)) {
                resolveReq({
                  status: 'fatal',
                  message: `R2 PUT ${cacheKey} failed with HTTP ${statusCode}: ${body.trim().slice(0, 200)}`
                })
                return
              }
              rejectReq(
                new Error(
                  `R2 PUT ${cacheKey} returned HTTP ${statusCode}: ${body.trim().slice(0, 200)}`
                )
              )
            })
          }
        )
        req.on('timeout', () => {
          req.destroy(new Error(`R2 PUT ${cacheKey} timed out after ${timeoutMs}ms`))
        })
        req.on('error', rejectReq)
        const stream = createReadStream(filePath)
        stream.on('error', (err) => req.destroy(err))
        stream.pipe(req)
      })

      return result
    } catch (error) {
      if (attempt === maxAttempts) {
        return { status: 'error', message: error.message }
      }
      await sleep(attempt * 500)
    }
  }
  return { status: 'error', message: `R2 PUT ${cacheKey} exhausted retries` }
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
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxAttempts = DEFAULT_MAX_ATTEMPTS,
  logger = console
}) {
  mkdirSync(cacheDir, { recursive: true })
  const config = resolveR2CacheConfig(env)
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
    downloadSingleObject({ config, cacheKey, cacheDir, timeoutMs, maxAttempts })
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
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxAttempts = DEFAULT_MAX_ATTEMPTS,
  logger = console
}) {
  if (env.R2_PE_CACHE_ALLOW_WRITE !== '1') {
    const reason = 'R2_PE_CACHE_ALLOW_WRITE=1 is required to write to the signed PE cache'
    logger.warn(`[windows-signed-pe-r2-cache] Skipping R2 upload: ${reason}`)
    return { skipped: true, reason, attempted: 0, uploaded: 0, errors: 0, bytes: 0 }
  }

  const config = resolveR2CacheConfig(env)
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
    uploadSingleObject({
      config,
      cacheKey,
      filePath: join(cacheDir, cacheKey),
      timeoutMs,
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

if (isCliInvocation) {
  const [command, ...args] = process.argv.slice(2)
  if (command === 'restore') {
    const [inputDir, cacheDir] = args
    if (!inputDir || !cacheDir) {
      process.stderr.write('Usage: windows-signed-pe-r2-cache.mjs restore <inputDir> <cacheDir>\n')
      process.exit(2)
    }
    const summary = await restoreSignedPeCacheFromR2({
      inputDir: resolve(inputDir),
      cacheDir: resolve(cacheDir)
    })
    console.log(
      `[windows-signed-pe-r2-cache] restore: ${summary.hits}/${summary.requested} hit(s) ` +
        `(${(summary.bytes / (1024 * 1024)).toFixed(2)} MiB), ${summary.misses} miss(es), ${summary.errors} error(s)`
    )
  } else if (command === 'upload') {
    const [cacheDir, listOrManifestPath] = args
    if (!cacheDir || !listOrManifestPath) {
      process.stderr.write(
        'Usage: windows-signed-pe-r2-cache.mjs upload <cacheDir> <verifiedListOrManifestPath>\n'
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
    console.log(
      `[windows-signed-pe-r2-cache] upload: ${summary.uploaded}/${summary.attempted} uploaded ` +
        `(${(summary.bytes / (1024 * 1024)).toFixed(2)} MiB), ${summary.errors} error(s)`
    )
  } else {
    process.stderr.write('Usage: windows-signed-pe-r2-cache.mjs <restore|upload> ...\n')
    process.exit(2)
  }
}
