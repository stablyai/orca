import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { connect as tlsConnect, type SecureContext } from 'node:tls'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { Worker, type WorkerOptions } from 'node:worker_threads'
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  createCrossSignedChainForHost,
  createSelfSignedCertForHost,
  listen,
  type Cleanups
} from './node-env-proxy-fetch.test-fixture'

const execFileAsync = promisify(execFile)
const HELPER_URL = pathToFileURL(join(import.meta.dirname, 'node-system-ca.ts')).href

const PROBE_SCRIPT = `
import * as tls from 'node:tls'
import { enableOsTrustForOrcaRequests, getOsTrustCa } from ${JSON.stringify(HELPER_URL)}
const before = [...tls.getCACertificates('default')]
const system = [...tls.getCACertificates('system')]
enableOsTrustForOrcaRequests()
const ca = await getOsTrustCa()
const after = [...tls.getCACertificates('default')]
process.stdout.write(JSON.stringify({ ca: ca ?? null, before, after, systemCount: system.length }))
`

const HANDSHAKE_PROBE_SCRIPT = `
import { createRequire } from 'node:module'
import * as tls from 'node:tls'
import {
  directFetchWithOsTrust,
  enableOsTrustForOrcaRequests,
  getOsTrustCa
} from ${JSON.stringify(HELPER_URL)}

const mode = process.argv[2]
const url = process.argv[3]
const certB = process.env.TEST_CERT_B ?? ''
if (mode !== 'sync-throwing-fetch' && mode !== 'async-rejecting-fetch') {
  enableOsTrustForOrcaRequests()
}

if (mode === 'global-dispatcher') {
  const { Agent, setGlobalDispatcher } = createRequire(${JSON.stringify(HELPER_URL)})('undici')
  setGlobalDispatcher(new Agent({ connect: { ca: [certB] } }))
  let rejected = false
  try {
    await directFetchWithOsTrust(url)
  } catch {
    rejected = true
  }
  process.stdout.write(JSON.stringify({ rejected }))
} else if (mode === 'factory-dispatcher') {
  const { Agent, Pool, setGlobalDispatcher } = createRequire(${JSON.stringify(HELPER_URL)})('undici')
  setGlobalDispatcher(
    new Agent({
      factory: (origin, opts) => new Pool(origin, { ...opts, connect: { ca: [certB] } })
    })
  )
  let rejected = false
  try {
    await directFetchWithOsTrust(url)
  } catch {
    rejected = true
  }
  process.stdout.write(JSON.stringify({ rejected }))
} else if (mode === 'preload-factory-dispatcher') {
  const ca = await getOsTrustCa()
  let rejected = false
  try {
    await directFetchWithOsTrust(url)
  } catch {
    rejected = true
  }
  process.stdout.write(JSON.stringify({ ca: ca ?? null, rejected }))
} else if (mode === 'sync-throwing-fetch') {
  globalThis.fetch = () => {
    throw new Error('custom fetch sync failure')
  }
  let threw = false
  try {
    enableOsTrustForOrcaRequests()
  } catch {
    threw = true
  }
  const ca = await getOsTrustCa()
  process.stdout.write(JSON.stringify({ threw, ca: ca ?? null }))
} else if (mode === 'async-rejecting-fetch') {
  globalThis.fetch = () => Promise.reject(new Error('custom fetch async rejection'))
  enableOsTrustForOrcaRequests()
  await new Promise((resolve) => setTimeout(resolve, 10))
  const ca = await getOsTrustCa()
  process.stdout.write(JSON.stringify({ ca: ca ?? null }))
} else if (mode === 'default-dispatcher') {
  const res1 = await directFetchWithOsTrust(url)
  const res2 = await directFetchWithOsTrust(url)
  process.stdout.write(JSON.stringify({ status1: res1.status, status2: res2.status }))
} else if (mode === 'post-resolution-restrict') {
  const first = await getOsTrustCa()
  const firstRes = await directFetchWithOsTrust(url)
  tls.setDefaultCACertificates([certB])
  const second = await getOsTrustCa()
  let secondRejected = false
  try {
    await directFetchWithOsTrust(url)
  } catch {
    secondRejected = true
  }
  process.stdout.write(
    JSON.stringify({
      firstCount: first?.length ?? 0,
      firstStatus: firstRes.status,
      secondCa: second ?? null,
      secondRejected
    })
  )
}
`

type ProbeResult = {
  ca: string[] | null
  before: string[]
  after: string[]
  systemCount: number
}

describe('node-system-ca security boundary', () => {
  let workDir: string
  let fixtureCert: string
  let fixtureCertB: string
  let fixtureCaPath: string
  let emptyCertDir: string
  let probePath: string
  let handshakeProbePath: string
  let preloadPath: string
  let preloadDispatcherPath: string
  let bundledConfigPath: string
  let noSystemConfigPath: string
  let httpsServer: HttpsServer
  let httpsPort: number

  beforeAll(async () => {
    workDir = mkdtempSync(join(tmpdir(), 'orca-system-ca-'))
    const fixture = createSelfSignedCertForHost('127.0.0.1')
    const fixtureB = createSelfSignedCertForHost('127.0.0.1')
    fixtureCert = fixture.cert
    fixtureCertB = fixtureB.cert
    fixtureCaPath = join(workDir, 'fixture-ca.pem')
    emptyCertDir = join(workDir, 'empty-certs')
    probePath = join(workDir, 'probe.mjs')
    handshakeProbePath = join(workDir, 'handshake-probe.mjs')
    preloadPath = join(workDir, 'preload.mjs')
    preloadDispatcherPath = join(workDir, 'preload-dispatcher.mjs')
    bundledConfigPath = join(workDir, 'bundled.config.json')
    noSystemConfigPath = join(workDir, 'no-system.config.json')

    writeFileSync(fixtureCaPath, fixtureCert)
    writeFileSync(probePath, PROBE_SCRIPT)
    writeFileSync(handshakeProbePath, HANDSHAKE_PROBE_SCRIPT)
    writeFileSync(
      preloadPath,
      `import * as tls from 'node:tls'\ntls.setDefaultCACertificates([${JSON.stringify(fixtureCert)}])\n`
    )
    writeFileSync(
      preloadDispatcherPath,
      `import { createRequire } from 'node:module'
const { Agent, Pool, setGlobalDispatcher } = createRequire(${JSON.stringify(HELPER_URL)})('undici')
const certB = process.env.TEST_CERT_B ?? ''
setGlobalDispatcher(
  new Agent({
    factory: (origin, opts) => new Pool(origin, { ...opts, connect: { ca: [certB] } })
  })
)
`
    )
    writeFileSync(bundledConfigPath, JSON.stringify({ nodeOptions: { 'use-bundled-ca': true } }))
    writeFileSync(noSystemConfigPath, JSON.stringify({ nodeOptions: { 'use-system-ca': false } }))

    httpsServer = createHttpsServer({ key: fixture.key, cert: fixture.cert }, (_req, res) => {
      res.writeHead(200).end('ok')
    })
    await new Promise<void>((resolve, reject) => {
      httpsServer.once('error', reject)
      httpsServer.listen(0, '127.0.0.1', () => {
        const addr = httpsServer.address()
        if (!addr || typeof addr === 'string') {
          reject(new Error('Expected TCP address'))
          return
        }
        httpsPort = addr.port
        resolve()
      })
    })
  })

  afterAll(async () => {
    await new Promise<void>((resolve) => httpsServer.close(() => resolve()))
    rmSync(workDir, { recursive: true, force: true })
  })

  function cleanProbeEnv(extra?: Record<string, string | undefined>): NodeJS.ProcessEnv {
    const baseEnv: Record<string, string | undefined> = { ...process.env }
    for (const key of [
      'NODE_USE_SYSTEM_CA',
      'NODE_EXTRA_CA_CERTS',
      'NODE_OPTIONS',
      'ORCA_NODE_OPTIONS',
      'ORCA_OS_CA_POLICY_SET',
      'BUN_OPTIONS',
      'SSL_CERT_FILE',
      'SSL_CERT_DIR'
    ]) {
      delete baseEnv[key]
    }
    if (process.platform === 'linux') {
      baseEnv.SSL_CERT_FILE = fixtureCaPath
      baseEnv.SSL_CERT_DIR = emptyCertDir
    }
    return { ...baseEnv, ...extra }
  }

  async function runProbe(opts: {
    nodeArgs?: string[]
    scriptArgs?: string[]
    env?: Record<string, string | undefined>
  }): Promise<ProbeResult> {
    const { stdout } = await execFileAsync(
      process.execPath,
      [...(opts.nodeArgs ?? []), probePath, ...(opts.scriptArgs ?? [])],
      { env: cleanProbeEnv(opts.env), cwd: workDir }
    )
    const parsed: ProbeResult = JSON.parse(stdout)
    return parsed
  }

  it('includes the OS fixture CA with no policy and leaves Node defaults untouched', async () => {
    const result = await runProbe({})
    expect(result.after).toEqual(result.before)
    if (process.platform === 'linux') {
      expect(result.ca).not.toBeNull()
      expect(result.ca).toContain(fixtureCert)
    } else if (result.systemCount > 0) {
      expect(result.ca).not.toBeNull()
    }
  })

  it('returns nothing and leaves Node defaults untouched for every admin CA policy source', async () => {
    const cliFlags = [
      '--use-bundled-ca',
      '--no-use-system-ca',
      '--use-openssl-ca',
      '--use-system-ca'
    ]
    const cases: {
      name: string
      nodeArgs?: string[]
      scriptArgs?: string[]
      env?: Record<string, string | undefined>
    }[] = [
      { name: 'NODE_USE_SYSTEM_CA=0', env: { NODE_USE_SYSTEM_CA: '0' } },
      { name: 'NODE_USE_SYSTEM_CA=1', env: { NODE_USE_SYSTEM_CA: '1' } },
      { name: 'NODE_EXTRA_CA_CERTS', env: { NODE_EXTRA_CA_CERTS: fixtureCaPath } },
      { name: 'ORCA_OS_CA_POLICY_SET=1', env: { ORCA_OS_CA_POLICY_SET: '1' } },
      ...cliFlags.map((flag) => ({ name: `execArgv ${flag}`, nodeArgs: [flag] })),
      ...cliFlags.map((flag) => ({ name: `NODE_OPTIONS ${flag}`, env: { NODE_OPTIONS: flag } })),
      ...cliFlags.map((flag) => ({
        name: `ORCA_NODE_OPTIONS ${flag}`,
        env: { ORCA_NODE_OPTIONS: flag }
      })),
      {
        name: 'config file use-bundled-ca (execArgv)',
        nodeArgs: [`--experimental-config-file=${bundledConfigPath}`]
      },
      {
        name: 'config file use-bundled-ca (launcher argv)',
        scriptArgs: [`--experimental-config-file=${bundledConfigPath}`]
      },
      {
        name: 'config file use-system-ca=false',
        nodeArgs: [`--experimental-config-file=${noSystemConfigPath}`]
      },
      {
        name: 'preload installing restricted default CA list',
        nodeArgs: [`--import=${pathToFileURL(preloadPath).href}`]
      },
      {
        name: 'quoted NODE_OPTIONS --use-bun""dled-ca',
        env: { NODE_OPTIONS: '--use-bun""dled-ca' }
      },
      {
        name: 'relative SSL_CERT_FILE',
        env: { SSL_CERT_FILE: relative(workDir, fixtureCaPath) }
      }
    ]

    const results = await Promise.all(
      cases.map(async (testCase) => ({ name: testCase.name, result: await runProbe(testCase) }))
    )

    for (const { name, result } of results) {
      expect(result.ca, name).toBeNull()
      expect(result.after, name).toEqual(result.before)
    }
  })

  it('honors a restrictive global fetch dispatcher and post-resolution setDefaultCACertificates on real handshakes', async () => {
    if (process.platform !== 'linux') {
      return
    }
    const url = `https://127.0.0.1:${httpsPort}/`
    const env = cleanProbeEnv({ TEST_CERT_B: fixtureCertB })

    const [
      defaultRun,
      restrictedGlobalRun,
      factoryGlobalRun,
      preloadFactoryRun,
      syncThrowRun,
      asyncRejectRun,
      postRestrictRun
    ] = await Promise.all([
      execFileAsync(process.execPath, [handshakeProbePath, 'default-dispatcher', url], {
        env,
        cwd: workDir
      }),
      execFileAsync(process.execPath, [handshakeProbePath, 'global-dispatcher', url], {
        env,
        cwd: workDir
      }),
      execFileAsync(process.execPath, [handshakeProbePath, 'factory-dispatcher', url], {
        env,
        cwd: workDir
      }),
      execFileAsync(
        process.execPath,
        [
          `--import=${pathToFileURL(preloadDispatcherPath).href}`,
          handshakeProbePath,
          'preload-factory-dispatcher',
          url
        ],
        {
          env,
          cwd: workDir
        }
      ),
      execFileAsync(process.execPath, [handshakeProbePath, 'sync-throwing-fetch', url], {
        env,
        cwd: workDir
      }),
      execFileAsync(process.execPath, [handshakeProbePath, 'async-rejecting-fetch', url], {
        env,
        cwd: workDir
      }),
      execFileAsync(process.execPath, [handshakeProbePath, 'post-resolution-restrict', url], {
        env,
        cwd: workDir
      })
    ])

    const defaultOut: { status1: number; status2: number } = JSON.parse(defaultRun.stdout)
    const restrictedGlobalOut: { rejected: boolean } = JSON.parse(restrictedGlobalRun.stdout)
    const factoryGlobalOut: { rejected: boolean } = JSON.parse(factoryGlobalRun.stdout)
    const preloadFactoryOut: { ca: string[] | null; rejected: boolean } = JSON.parse(
      preloadFactoryRun.stdout
    )
    const syncThrowOut: { threw: boolean; ca: string[] | null } = JSON.parse(syncThrowRun.stdout)
    const asyncRejectOut: { ca: string[] | null } = JSON.parse(asyncRejectRun.stdout)
    const postRestrictOut: {
      firstCount: number
      firstStatus: number
      secondCa: string[] | null
      secondRejected: boolean
    } = JSON.parse(postRestrictRun.stdout)

    expect(defaultOut.status1).toBe(200)
    expect(defaultOut.status2).toBe(200)
    expect(restrictedGlobalOut.rejected).toBe(true)
    expect(factoryGlobalOut.rejected).toBe(true)
    expect(preloadFactoryOut.ca).toBeNull()
    expect(preloadFactoryOut.rejected).toBe(true)
    expect(syncThrowOut.threw).toBe(false)
    expect(syncThrowOut.ca).toBeNull()
    expect(asyncRejectOut.ca).toBeNull()
    expect(postRestrictOut.firstCount).toBeGreaterThan(0)
    expect(postRestrictOut.firstStatus).toBe(200)
    expect(postRestrictOut.secondCa).toBeNull()
    expect(postRestrictOut.secondRejected).toBe(true)
  })

  it('keeps bundled chains valid when the system list holds a cross-signed root', async () => {
    const chain = createCrossSignedChainForHost('127.0.0.1')
    const cleanups: Cleanups = []
    onTestFinished(async () => {
      vi.doUnmock('./node-system-ca')
      vi.doUnmock('../worker-threads/worker-thread-spawn')
      Reflect.deleteProperty(process.versions, 'electron')
      await Promise.all(cleanups.map((cleanup) => cleanup()))
    })
    const port = await listen(createHttpsServer({ key: chain.key, cert: chain.cert }), cleanups)
    Object.defineProperty(process.versions, 'electron', { value: '45.0.0', configurable: true })
    vi.doMock('./node-system-ca', () => ({ getBundledCaWithoutPolicy: () => [chain.root] }))
    const system = JSON.stringify([fixtureCert, chain.crossSignedRoot, 'unreadable'])
    vi.doMock('../worker-threads/worker-thread-spawn', () => ({
      spawnWorkerThread: (source: string, options: WorkerOptions) =>
        new Worker(`require('node:tls').getCACertificates = () => ${system}\n${source}`, options)
    }))
    const { getDesktopOsTrustContext } = await import('./desktop-os-trust-context')
    const secureContext = await getDesktopOsTrustContext()

    await expect(dialTls(port, secureContext)).resolves.toBe('trusted')
    await expect(dialTls(httpsPort, secureContext)).resolves.toBe('trusted')
  })
})

function dialTls(port: number, secureContext: SecureContext | undefined): Promise<string> {
  return new Promise((resolve) => {
    const socket = tlsConnect({ host: '127.0.0.1', port, secureContext }, () => {
      socket.destroy()
      resolve('trusted')
    })
    socket.once('error', (error) => resolve(error.message))
  })
}
