// Low-level AWS SigV4 signing and streaming HTTP/HTTPS GET/PUT helpers for Cloudflare R2.
// Enforces both inactivity timeouts and total per-attempt deadlines, and cleans up streams/temp files on failure.

import { createHash, createHmac, randomBytes } from 'node:crypto'
import { createReadStream, createWriteStream, renameSync, rmSync, statSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'

const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
const MIN_TRANSFER_BYTES_PER_SEC = 256 * 1024

export function computeAttemptDeadlineMs(
  baseDeadlineMs,
  byteLength,
  minBytesPerSec = MIN_TRANSFER_BYTES_PER_SEC
) {
  if (!Number.isFinite(byteLength) || byteLength <= 0 || minBytesPerSec <= 0) {
    return baseDeadlineMs
  }
  return Math.max(baseDeadlineMs, Math.ceil(byteLength / minBytesPerSec) * 1000)
}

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

export function encodeRawPathSegments(segments) {
  return `/${segments.map((segment) => encodeRfc3986Segment(segment)).join('/')}`
}

export function createSigV4Headers({
  method,
  url,
  canonicalUri,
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
  // Sign the exact single-encoded path sent over HTTP; decode first if caller only supplied a URL.
  const signedPath =
    canonicalUri ??
    encodeRawPathSegments(
      url.pathname
        .split('/')
        .slice(1)
        .map((segment) => decodeURIComponent(segment))
    )
  const canonicalHeaders =
    `host:${url.host}\n` + `x-amz-content-sha256:${payloadHash}\n` + `x-amz-date:${amzDate}\n`
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date'
  const canonicalRequest = [
    method,
    signedPath,
    '',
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

function buildObjectRequestTarget(config, cacheKey) {
  const encodedPath = encodeRawPathSegments([
    ...(config.basePathSegments ?? []),
    config.bucket,
    ...config.prefix.split('/'),
    cacheKey
  ])
  const url = new URL(config.endpoint)
  url.pathname = encodedPath
  return { url, canonicalUri: encodedPath }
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
  return (
    statusCode === 401 ||
    statusCode === 403 ||
    (statusCode === 404 && /<Code>NoSuchBucket<\/Code>/i.test(body))
  )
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

export async function downloadSingleR2Object({
  config,
  cacheKey,
  cacheDir,
  timeoutMs,
  attemptDeadlineMs,
  maxAttempts
}) {
  const { url, canonicalUri } = buildObjectRequestTarget(config, cacheKey)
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
        canonicalUri,
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
        payloadHash: EMPTY_SHA256
      })

      const result = await new Promise((resolveReq, rejectReq) => {
        let settled = false
        let activeRes = null
        let activeOut = null
        let deadlineTimer = null
        const scheduleDeadline = (ms) => {
          if (deadlineTimer) {
            clearTimeout(deadlineTimer)
          }
          deadlineTimer = setTimeout(() => {
            const err = new Error(`R2 GET ${cacheKey} exceeded total deadline of ${ms}ms`)
            req.destroy(err)
            finishReject(err)
          }, ms)
          deadlineTimer.unref()
        }
        const finishResolve = (value) => {
          if (settled) {
            return
          }
          settled = true
          if (deadlineTimer) {
            clearTimeout(deadlineTimer)
          }
          resolveReq(value)
        }
        const finishReject = (err) => {
          if (settled) {
            return
          }
          settled = true
          if (deadlineTimer) {
            clearTimeout(deadlineTimer)
          }
          if (activeRes && !activeRes.destroyed) {
            activeRes.destroy()
          }
          const outStream = activeOut
          if (outStream && !outStream.closed) {
            outStream.once('close', () => rejectReq(err))
            if (!outStream.destroyed) {
              outStream.destroy()
            }
            return
          }
          rejectReq(err)
        }

        const req = transport.request(
          url,
          { method: 'GET', path: canonicalUri, headers, timeout: timeoutMs },
          (res) => {
            activeRes = res
            const statusCode = res.statusCode ?? 0
            if (statusCode === 200) {
              const expectedLength = res.headers['content-length']
                ? Number(res.headers['content-length'])
                : null
              const scaledDeadlineMs = computeAttemptDeadlineMs(attemptDeadlineMs, expectedLength)
              if (scaledDeadlineMs > attemptDeadlineMs) {
                scheduleDeadline(scaledDeadlineMs)
              }
              let receivedBytes = 0
              res.on('data', (chunk) => {
                receivedBytes += chunk.length
              })
              const out = createWriteStream(tmpPath)
              activeOut = out
              pipeline(res, out)
                .then(() => {
                  if (settled) {
                    return
                  }
                  if (
                    expectedLength !== null &&
                    Number.isFinite(expectedLength) &&
                    receivedBytes !== expectedLength
                  ) {
                    finishReject(
                      new Error(
                        `Truncated R2 response for ${cacheKey}: ${receivedBytes}/${expectedLength}`
                      )
                    )
                    return
                  }
                  renameSync(tmpPath, destPath)
                  finishResolve({ status: 'hit', bytes: receivedBytes })
                })
                .catch(finishReject)
              return
            }
            readSmallErrorBody(res).then((body) => {
              if (isFatalR2Error(statusCode, body)) {
                finishResolve({
                  status: 'fatal',
                  message: `R2 GET ${cacheKey} failed with HTTP ${statusCode}: ${body.trim().slice(0, 200)}`
                })
                return
              }
              if (statusCode === 404) {
                finishResolve({ status: 'miss' })
                return
              }
              finishReject(
                new Error(
                  `R2 GET ${cacheKey} returned HTTP ${statusCode}: ${body.trim().slice(0, 200)}`
                )
              )
            })
          }
        )
        scheduleDeadline(attemptDeadlineMs)

        req.on('timeout', () => {
          req.destroy(new Error(`R2 GET ${cacheKey} timed out after ${timeoutMs}ms of inactivity`))
        })
        req.on('error', finishReject)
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

export async function uploadSingleR2Object({
  config,
  cacheKey,
  filePath,
  timeoutMs,
  attemptDeadlineMs,
  maxAttempts
}) {
  const { url, canonicalUri } = buildObjectRequestTarget(config, cacheKey)
  const transport = requestTransport(url)
  let stats
  let payloadHash
  try {
    stats = statSync(filePath)
    payloadHash = await hashFileStreaming(filePath)
  } catch (error) {
    return {
      status: 'error',
      message: `Could not read ${cacheKey} for R2 upload: ${error.message}`
    }
  }

  const effectiveDeadlineMs = computeAttemptDeadlineMs(attemptDeadlineMs, stats.size)

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const headers = {
        ...createSigV4Headers({
          method: 'PUT',
          url,
          canonicalUri,
          accessKeyId: config.accessKeyId,
          secretAccessKey: config.secretAccessKey,
          payloadHash
        }),
        'Content-Length': String(stats.size),
        'Content-Type': 'application/octet-stream'
      }

      const result = await new Promise((resolveReq, rejectReq) => {
        let settled = false
        let stream = null
        const closeSourceStream = () => {
          if (stream && !stream.destroyed) {
            stream.destroy()
          }
        }
        const finishResolve = (value) => {
          if (settled) {
            return
          }
          settled = true
          clearTimeout(deadlineTimer)
          closeSourceStream()
          resolveReq(value)
        }
        const finishReject = (err) => {
          if (settled) {
            return
          }
          settled = true
          clearTimeout(deadlineTimer)
          closeSourceStream()
          rejectReq(err)
        }

        const req = transport.request(
          url,
          { method: 'PUT', path: canonicalUri, headers, timeout: timeoutMs },
          (res) => {
            const statusCode = res.statusCode ?? 0
            readSmallErrorBody(res).then((body) => {
              if (statusCode >= 200 && statusCode < 300) {
                finishResolve({ status: 'uploaded', bytes: stats.size })
                return
              }
              if (isFatalR2Error(statusCode, body)) {
                finishResolve({
                  status: 'fatal',
                  message: `R2 PUT ${cacheKey} failed with HTTP ${statusCode}: ${body.trim().slice(0, 200)}`
                })
                return
              }
              finishReject(
                new Error(
                  `R2 PUT ${cacheKey} returned HTTP ${statusCode}: ${body.trim().slice(0, 200)}`
                )
              )
            })
          }
        )
        const deadlineTimer = setTimeout(() => {
          const err = new Error(
            `R2 PUT ${cacheKey} exceeded total deadline of ${effectiveDeadlineMs}ms`
          )
          closeSourceStream()
          req.destroy(err)
          finishReject(err)
        }, effectiveDeadlineMs)
        deadlineTimer.unref()

        req.on('timeout', () => {
          closeSourceStream()
          req.destroy(new Error(`R2 PUT ${cacheKey} timed out after ${timeoutMs}ms of inactivity`))
        })
        req.on('close', () => {
          if (!settled) {
            closeSourceStream()
          }
        })
        req.on('error', finishReject)
        stream = createReadStream(filePath)
        stream.on('error', (err) => {
          req.destroy(err)
          finishReject(err)
        })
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
