import type { IncomingHttpHeaders } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../../network/http-client'
import {
  type Cleanups,
  PROXY_ENV_KEYS,
  startConnectProxy,
  startHttpsServer
} from '../../network/node-env-proxy-fetch.test-fixture'
import { uploadSkillPackageToSignedPolicy } from './skill-cloud-direct-upload'

const UPLOAD_HOST = 'uploads.example.test'

describe('uploadSkillPackageToSignedPolicy', () => {
  const cleanups: Cleanups = []

  afterEach(async () => {
    vi.unstubAllEnvs()
    setMainHttpClient(null)
    while (cleanups.length > 0) {
      await cleanups.pop()!()
    }
  })

  it('uploads end-to-end through the default headless client and HTTPS_PROXY', async () => {
    const payload = Buffer.from('proxied-skill-package-payload-abcdef')
    const dir = await mkdtemp(join(tmpdir(), 'orca-skill-upload-test-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    const archivePath = join(dir, 'package.tar.gz')
    await writeFile(archivePath, payload)

    const received = Promise.withResolvers<{
      method: string | undefined
      headers: IncomingHttpHeaders
      body: Buffer
    }>()
    const originPort = await startHttpsServer(
      UPLOAD_HOST,
      (req, res) => {
        const chunks: Buffer[] = []
        req.on('data', (chunk: Buffer) => chunks.push(chunk))
        req.on('end', () => {
          received.resolve({
            method: req.method,
            headers: req.headers,
            body: Buffer.concat(chunks)
          })
          res.writeHead(204).end()
        })
      },
      cleanups
    )
    const proxy = await startConnectProxy({ [`${UPLOAD_HOST}:443`]: originPort }, cleanups)
    for (const envKey of PROXY_ENV_KEYS) {
      vi.stubEnv(envKey, '')
    }
    vi.stubEnv('HTTPS_PROXY', `http://127.0.0.1:${proxy.port}`)

    await uploadSkillPackageToSignedPolicy({
      policy: { url: `https://${UPLOAD_HOST}/upload`, fields: { key: 'skills/proxied/v1.tar.gz' } },
      archivePath,
      expectedBytes: payload.length
    })

    expect(proxy.connects).toEqual([`${UPLOAD_HOST}:443`])
    const { method, headers, body } = await received.promise
    expect(method).toBe('POST')
    const boundary = /^multipart\/form-data; boundary=(orca-skill-[0-9a-f]{36})$/.exec(
      String(headers['content-type'])
    )?.[1]
    expect(boundary).toBeDefined()
    const expectedBody = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="key"\r\n\r\nskills/proxied/v1.tar.gz\r\n` +
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="package.tar.gz"\r\nContent-Type: application/vnd.orca.skill+tar+gzip\r\n\r\n`,
        'utf8'
      ),
      payload,
      Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8')
    ])
    expect(headers['content-length']).toBe(String(expectedBody.length))
    expect(headers['transfer-encoding']).toBeUndefined()
    expect(body.equals(expectedBody)).toBe(true)
  })
})
