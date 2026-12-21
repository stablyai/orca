import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createCaSignedCertForHost } from './node-env-proxy-fetch.test-fixture'

const execFileAsync = promisify(execFile)
const HELPER_URL = pathToFileURL(join(import.meta.dirname, 'node-system-ca.ts')).href
const PROBE_SCRIPT = `
import { readFileSync } from 'node:fs'
import { directFetchWithOsTrust } from ${JSON.stringify(HELPER_URL)}

const url = process.argv[2]
const extraCa = process.argv[3] ? [readFileSync(process.argv[3], 'utf8')] : undefined
try {
  const response = await directFetchWithOsTrust(url, undefined, undefined, extraCa)
  process.stdout.write(JSON.stringify({ status: response.status, body: await response.text() }))
} catch (error) {
  process.stdout.write(JSON.stringify({ error: String(error) }))
}
`

describe('Node custom CA trust', () => {
  let workDir: string
  let scriptPath: string
  let caPath: string
  let otherCaPath: string
  let server: HttpsServer
  let url: string

  beforeAll(async () => {
    workDir = mkdtempSync(join(tmpdir(), 'orca-custom-ca-'))
    scriptPath = join(workDir, 'probe.mjs')
    caPath = join(workDir, 'ca.pem')
    otherCaPath = join(workDir, 'other-ca.pem')
    const { caCert, leafCert, leafKey } = createCaSignedCertForHost('127.0.0.1')
    writeFileSync(scriptPath, PROBE_SCRIPT)
    writeFileSync(caPath, caCert)
    writeFileSync(otherCaPath, createCaSignedCertForHost('127.0.0.1').caCert)
    server = createHttpsServer({ key: leafKey, cert: leafCert }, (_req, res) => {
      res.writeHead(200).end('ok')
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        const address = server.address()
        if (!address || typeof address === 'string') {
          reject(new Error('Expected TCP address'))
          return
        }
        url = `https://127.0.0.1:${address.port}/`
        resolve()
      })
    })
  })

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(workDir, { recursive: true, force: true })
  })

  function cleanEnv(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env }
    for (const key of [
      'NODE_USE_SYSTEM_CA',
      'NODE_EXTRA_CA_CERTS',
      'NODE_OPTIONS',
      'ORCA_NODE_OPTIONS',
      'ORCA_OS_CA_POLICY_SET',
      'BUN_OPTIONS',
      'SSL_CERT_FILE',
      'SSL_CERT_DIR',
      'HTTP_PROXY',
      'HTTPS_PROXY',
      'ALL_PROXY',
      'http_proxy',
      'https_proxy',
      'all_proxy'
    ]) {
      delete env[key]
    }
    return env
  }

  async function runProbe(
    caFile?: string
  ): Promise<{ status?: number; body?: string; error?: string }> {
    const { stdout } = await execFileAsync(
      process.execPath,
      [scriptPath, url, ...(caFile ? [caFile] : [])],
      { env: cleanEnv(), cwd: workDir }
    )
    return JSON.parse(stdout)
  }

  it('trusts a private CA supplied for one request', async () => {
    expect(await runProbe(caPath)).toEqual({ status: 200, body: 'ok' })
  })

  it('rejects the server without the CA or with an unrelated CA', async () => {
    expect((await runProbe()).error).toBeDefined()
    expect((await runProbe(otherCaPath)).error).toBeDefined()
  })
})
