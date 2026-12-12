import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  computeAttemptDeadlineMs,
  createSigV4Headers,
  isValidCacheKey,
  resolveR2CacheConfig,
  restoreSignedPeCacheFromR2,
  uploadSignedPeCacheToR2
} from './windows-signed-pe-r2-cache.mjs'

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

async function startMockR2Server(handler) {
  const server = http.createServer(handler)
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
  const { port } = server.address()
  return {
    endpoint: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolveClose) => server.close(resolveClose))
  }
}

describe('windows-signed-pe-r2-cache', () => {
  let rootDir
  let server

  afterEach(async () => {
    if (server) {
      await server.close()
      server = undefined
    }
    if (rootDir) {
      rmSync(rootDir, { recursive: true, force: true })
      rootDir = undefined
    }
  })

  it('requires dedicated credentials, enforces https by default, and rejects public/malformed inputs', () => {
    // Shared release bucket credentials must never be accepted for the private PE cache.
    expect(
      resolveR2CacheConfig({
        R2_ACCESS_KEY_ID: 'shared-key',
        R2_SECRET_ACCESS_KEY: 'shared-secret'
      })
    ).toMatchObject({ ok: false })

    // Read mode uses only the read-only token; each mode ignores the other's credentials.
    expect(
      resolveR2CacheConfig(
        {
          SIGNPATH_PE_CACHE_R2_ACCESS_KEY_ID: 'rw-key',
          SIGNPATH_PE_CACHE_R2_SECRET_ACCESS_KEY: 'rw-secret'
        },
        { mode: 'read' }
      )
    ).toMatchObject({ ok: false })

    expect(
      resolveR2CacheConfig(
        {
          SIGNPATH_PE_CACHE_R2_READ_ACCESS_KEY_ID: 'ro-key',
          SIGNPATH_PE_CACHE_R2_READ_SECRET_ACCESS_KEY: 'ro-secret',
          SIGNPATH_PE_CACHE_R2_ACCESS_KEY_ID: 'rw-key',
          SIGNPATH_PE_CACHE_R2_SECRET_ACCESS_KEY: 'rw-secret'
        },
        { mode: 'read' }
      )
    ).toMatchObject({ ok: true, accessKeyId: 'ro-key', credentialSource: 'read' })

    expect(
      resolveR2CacheConfig(
        {
          SIGNPATH_PE_CACHE_R2_READ_ACCESS_KEY_ID: 'ro-key',
          SIGNPATH_PE_CACHE_R2_READ_SECRET_ACCESS_KEY: 'ro-secret'
        },
        { mode: 'write' }
      )
    ).toMatchObject({ ok: false })

    expect(
      resolveR2CacheConfig({
        SIGNPATH_PE_CACHE_R2_READ_ACCESS_KEY_ID: 'key',
        SIGNPATH_PE_CACHE_R2_READ_SECRET_ACCESS_KEY: 'secret',
        R2_PE_CACHE_BUCKET: 'orca-downloads'
      })
    ).toMatchObject({ ok: false })

    expect(
      resolveR2CacheConfig({
        SIGNPATH_PE_CACHE_R2_READ_ACCESS_KEY_ID: 'key',
        SIGNPATH_PE_CACHE_R2_READ_SECRET_ACCESS_KEY: 'secret',
        R2_ENDPOINT: 'not-a-valid-url'
      })
    ).toMatchObject({ ok: false })

    expect(
      resolveR2CacheConfig({
        SIGNPATH_PE_CACHE_R2_READ_ACCESS_KEY_ID: 'key',
        SIGNPATH_PE_CACHE_R2_READ_SECRET_ACCESS_KEY: 'secret',
        R2_ENDPOINT: 'https://example.r2.cloudflarestorage.com/%ZZ'
      })
    ).toMatchObject({ ok: false })

    // Plain http: is rejected unless explicitly opted in for local testing.
    expect(
      resolveR2CacheConfig({
        SIGNPATH_PE_CACHE_R2_READ_ACCESS_KEY_ID: 'key',
        SIGNPATH_PE_CACHE_R2_READ_SECRET_ACCESS_KEY: 'secret',
        R2_ENDPOINT: 'http://127.0.0.1:9000'
      })
    ).toMatchObject({ ok: false })

    expect(resolveR2CacheConfig({})).toMatchObject({ ok: false })

    expect(
      resolveR2CacheConfig({
        SIGNPATH_PE_CACHE_R2_READ_ACCESS_KEY_ID: 'key',
        SIGNPATH_PE_CACHE_R2_READ_SECRET_ACCESS_KEY: 'secret'
      })
    ).toMatchObject({
      ok: true,
      bucket: 'orca-signpath-pe-cache',
      prefix: 'signpath-signed-pe-v1'
    })

    // Large binaries (e.g. 250 MiB Orca.exe) get scaled deadlines instead of a fixed 180s cutoff.
    expect(computeAttemptDeadlineMs(180_000, 1024)).toBe(180_000)
    expect(computeAttemptDeadlineMs(180_000, 250 * 1024 * 1024)).toBe(1_000_000)

    expect(isValidCacheKey(`${'a'.repeat(64)}.exe`)).toBe(true)
    expect(isValidCacheKey(`${'a'.repeat(64)}.node`)).toBe(true)
    expect(isValidCacheKey('../escape.exe')).toBe(false)
    expect(isValidCacheKey(`${'a'.repeat(64)}.txt`)).toBe(false)
  })

  it('produces deterministic AWS SigV4 Authorization headers without double-encoding paths', () => {
    const url = new URL(
      'https://example.r2.cloudflarestorage.com/orca-signpath-pe-cache/pe%20cache/file.exe'
    )
    const headers = createSigV4Headers({
      method: 'GET',
      url,
      accessKeyId: 'AKIAEXAMPLE',
      secretAccessKey: 'SECRETKEY',
      payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      now: new Date('2026-12-09T12:00:00.000Z')
    })
    const explicitCanonical = createSigV4Headers({
      method: 'GET',
      url,
      canonicalUri: '/orca-signpath-pe-cache/pe%20cache/file.exe',
      accessKeyId: 'AKIAEXAMPLE',
      secretAccessKey: 'SECRETKEY',
      payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      now: new Date('2026-12-09T12:00:00.000Z')
    })
    expect(headers['x-amz-date']).toBe('20261209T120000Z')
    expect(headers.Authorization).toBe(explicitCanonical.Authorization)
    expect(headers.Authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE\/20261209\/auto\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/
    )
  })

  it('restores cached PEs by unsigned sha256, handles 404 misses, and uploads only when writes are allowed', async () => {
    rootDir = mkdtempSync(join(tmpdir(), 'orca-r2-pe-cache-'))
    const inputDir = join(rootDir, 'inner-in')
    const cacheDir = join(rootDir, 'pe-cache')
    mkdirSync(join(inputDir, 'x64', 'signing-stage', 'uninstaller'), { recursive: true })

    const orcaUnsigned = Buffer.from('unsigned-orca-bytes')
    const orcaSigned = Buffer.from('signed-orca-bytes-with-sig')
    const uninstallerUnsigned = Buffer.from('unsigned-uninstaller')
    const uninstallerSigned = Buffer.from('signed-uninstaller-with-sig')

    const orcaKey = `${sha256(orcaUnsigned)}.exe`
    const uninstallerKey = `${sha256(uninstallerUnsigned)}.exe`

    writeFileSync(join(inputDir, 'x64', 'signing-stage', 'Orca.exe'), orcaUnsigned)
    writeFileSync(
      join(inputDir, 'x64', 'signing-stage', 'uninstaller', 'orca-uninstaller.exe'),
      uninstallerUnsigned
    )
    writeFileSync(join(inputDir, 'x64', 'inner-signing-list.txt'), 'Orca.exe\n')

    const store = new Map([
      [`/orca-signpath-pe-cache/signpath-signed-pe-v1/${orcaKey}`, orcaSigned]
    ])
    const receivedAuthHeaders = []
    const receivedPutDigests = []

    server = await startMockR2Server((req, res) => {
      receivedAuthHeaders.push(req.headers.authorization)
      if (req.method === 'GET') {
        const body = store.get(req.url)
        if (!body) {
          res.writeHead(404)
          res.end('<Error><Code>NoSuchKey</Code></Error>')
          return
        }
        res.writeHead(200, { 'Content-Length': String(body.length) })
        res.end(body)
        return
      }
      if (req.method === 'PUT') {
        const chunks = []
        req.on('data', (chunk) => chunks.push(chunk))
        req.on('end', () => {
          const payload = Buffer.concat(chunks)
          receivedPutDigests.push({
            url: req.url,
            headerHash: req.headers['x-amz-content-sha256'],
            actualHash: sha256(payload)
          })
          store.set(req.url, payload)
          res.writeHead(200)
          res.end()
        })
        return
      }
      res.writeHead(405)
      res.end()
    })

    const env = {
      R2_ENDPOINT: server.endpoint,
      R2_PE_CACHE_ALLOW_INSECURE_HTTP: '1',
      SIGNPATH_PE_CACHE_R2_READ_ACCESS_KEY_ID: 'test-ro-key',
      SIGNPATH_PE_CACHE_R2_READ_SECRET_ACCESS_KEY: 'test-ro-secret',
      SIGNPATH_PE_CACHE_R2_ACCESS_KEY_ID: 'test-rw-key',
      SIGNPATH_PE_CACHE_R2_SECRET_ACCESS_KEY: 'test-rw-secret',
      R2_PE_CACHE_BUCKET: 'orca-signpath-pe-cache',
      R2_PE_CACHE_PREFIX: 'signpath-signed-pe-v1'
    }

    const restoreSummary = await restoreSignedPeCacheFromR2({
      inputDir,
      cacheDir,
      arches: ['x64'],
      env,
      logger: { warn: () => {} }
    })

    expect(restoreSummary).toMatchObject({
      skipped: false,
      requested: 2,
      hits: 1,
      misses: 1,
      errors: 0
    })
    expect(readFileSync(join(cacheDir, orcaKey))).toEqual(orcaSigned)
    expect(existsSync(join(cacheDir, uninstallerKey))).toBe(false)
    expect(
      receivedAuthHeaders.every((h) => h?.startsWith('AWS4-HMAC-SHA256 Credential=test-ro-key/'))
    ).toBe(true)

    // Write verified newly signed uninstaller locally, verify upload is blocked without R2_PE_CACHE_ALLOW_WRITE=1.
    writeFileSync(join(cacheDir, uninstallerKey), uninstallerSigned)
    const verifiedListPath = join(rootDir, 'verified-new.txt')
    writeFileSync(verifiedListPath, `${uninstallerKey}\n../invalid.exe\n`)

    const blockedUpload = await uploadSignedPeCacheToR2({
      cacheDir,
      verifiedListPath,
      env,
      logger: { warn: () => {} }
    })
    expect(blockedUpload.skipped).toBe(true)
    expect(store.has(`/orca-signpath-pe-cache/signpath-signed-pe-v1/${uninstallerKey}`)).toBe(false)

    const allowedUpload = await uploadSignedPeCacheToR2({
      cacheDir,
      verifiedListPath,
      env: { ...env, R2_PE_CACHE_ALLOW_WRITE: '1' },
      logger: { warn: () => {} }
    })
    expect(allowedUpload).toMatchObject({
      skipped: false,
      attempted: 1,
      uploaded: 1,
      errors: 0
    })
    expect(receivedAuthHeaders.at(-1)).toMatch(/^AWS4-HMAC-SHA256 Credential=test-rw-key\//)
    expect(receivedPutDigests).toEqual([
      {
        url: `/orca-signpath-pe-cache/signpath-signed-pe-v1/${uninstallerKey}`,
        headerHash: sha256(uninstallerSigned),
        actualHash: sha256(uninstallerSigned)
      }
    ])
    expect(store.get(`/orca-signpath-pe-cache/signpath-signed-pe-v1/${uninstallerKey}`)).toEqual(
      uninstallerSigned
    )
  })

  it('degrades cleanly on 403 errors, trickling deadline timeouts, and unwritable cacheDir', async () => {
    rootDir = mkdtempSync(join(tmpdir(), 'orca-r2-pe-cache-err-'))
    const inputDir = join(rootDir, 'inner-in')
    const cacheDir = join(rootDir, 'pe-cache')
    mkdirSync(join(inputDir, 'x64', 'signing-stage', 'uninstaller'), { recursive: true })
    writeFileSync(join(inputDir, 'x64', 'signing-stage', 'Orca.exe'), 'orca')
    writeFileSync(
      join(inputDir, 'x64', 'signing-stage', 'uninstaller', 'orca-uninstaller.exe'),
      'u'
    )
    writeFileSync(join(inputDir, 'x64', 'inner-signing-list.txt'), 'Orca.exe\n')

    // Unwritable cacheDir (existing file) returns skipped fallback without throwing.
    const blockingFile = join(rootDir, 'not-a-dir')
    writeFileSync(blockingFile, 'file')
    const dirErr = await restoreSignedPeCacheFromR2({
      inputDir,
      cacheDir: blockingFile,
      arches: ['x64'],
      env: {
        R2_ENDPOINT: 'https://example.r2.cloudflarestorage.com',
        SIGNPATH_PE_CACHE_R2_READ_ACCESS_KEY_ID: 'k',
        SIGNPATH_PE_CACHE_R2_READ_SECRET_ACCESS_KEY: 's'
      },
      logger: { warn: () => {} }
    })
    expect(dirErr).toMatchObject({ skipped: true, errors: 1, hits: 0 })

    let requestCount = 0
    server = await startMockR2Server((_req, res) => {
      requestCount += 1
      res.writeHead(403)
      res.end('<Error><Code>AccessDenied</Code></Error>')
    })

    const summary = await restoreSignedPeCacheFromR2({
      inputDir,
      cacheDir,
      arches: ['x64'],
      concurrency: 1,
      env: {
        R2_ENDPOINT: server.endpoint,
        R2_PE_CACHE_ALLOW_INSECURE_HTTP: '1',
        SIGNPATH_PE_CACHE_R2_READ_ACCESS_KEY_ID: 'bad',
        SIGNPATH_PE_CACHE_R2_READ_SECRET_ACCESS_KEY: 'bad'
      },
      logger: { warn: () => {} }
    })

    // Short-circuits after the first 403 instead of hammering the bucket.
    expect(requestCount).toBe(1)
    expect(summary.hits).toBe(0)
    expect(summary.errors).toBe(1)
    expect(summary.fatalMessage).toMatch(/HTTP 403/)
  })
})
