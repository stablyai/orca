import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { buildSync } from 'esbuild'
import { afterEach, expect, it, vi } from 'vitest'
import {
  getAppEnvironment,
  hasAppEnvironment,
  setAppEnvironment
} from '../../../../shared/app-lifecycle/app-environment'
import type { CodexProjectTrustWorkerRequest } from './codex-project-trust-worker-protocol'
import type * as WorkerSpawn from './codex-project-trust-worker-spawn'

// The test setup mocks this module so no test spawns the real worker; this one builds its own.
const { codexProjectTrustWorkerData } = await vi.importActual<typeof WorkerSpawn>(
  './codex-project-trust-worker-spawn'
)
let root = ''
let worker: Worker | null = null
const previousEnvironment = hasAppEnvironment() ? getAppEnvironment() : null
afterEach(async () => {
  await worker?.terminate()
  worker = null
  if (previousEnvironment) {
    setAppEnvironment(previousEnvironment)
  }
  if (root) {
    rmSync(root, { recursive: true, force: true })
  }
})

it("keeps a credential gateway home's provider when the trust worker thread runs the launch mirror", async () => {
  root = mkdtempSync(join(tmpdir(), 'gw-worker-'))
  const userData = join(root, 'userData')
  setAppEnvironment({
    getPath: () => userData,
    getAppPath: () => root,
    getVersion: () => '0.0.0-test',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  const systemHomePath = join(root, 'system')
  const runtimeHomePath = join(
    userData,
    'worker-account-grants',
    'peers',
    'p',
    'codex-credential-gateway',
    'home'
  )
  mkdirSync(systemHomePath, { recursive: true })
  mkdirSync(runtimeHomePath, { recursive: true })
  writeFileSync(join(systemHomePath, 'config.toml'), 'model = "x"\n[projects."/repo"]\n')
  const gateway = 'model_provider = "orca-credential-gateway"\n'
  writeFileSync(join(runtimeHomePath, 'config.toml'), gateway)
  const entry = join(root, 'codex-project-trust-worker-entry.js')
  buildSync({
    entryPoints: [join(__dirname, 'codex-project-trust-worker-entry.ts')],
    outfile: entry,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    logLevel: 'silent'
  })

  worker = new Worker(entry, { workerData: codexProjectTrustWorkerData() })
  const request: CodexProjectTrustWorkerRequest = {
    id: 1,
    kind: 'hookPass',
    mode: 'mirror',
    runtimeHomePath,
    configMirror: { runtimeHomePath, systemHomePath },
    observation: null
  }
  worker.postMessage(request)
  const [response]: unknown[] = await once(worker, 'message')

  expect(response).toMatchObject({ id: 1, ok: true })
  const config = readFileSync(join(runtimeHomePath, 'config.toml'), 'utf8')
  expect(config.startsWith(gateway)).toBe(true)
  expect(config).not.toContain('model = "x"')
  expect(config).not.toContain('/repo')
})
