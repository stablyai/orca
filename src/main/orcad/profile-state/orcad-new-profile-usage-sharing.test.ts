import { build } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { Store } from '../../persistence/loading-store/store'
import { resolveConsent } from '../../telemetry/consent'
import {
  createOrcadProfileStateStartup,
  setDesktopCoreWslStartup
} from './orcad-profile-state-startup'

let root: string
let workerPath: string
const userDataPaths: string[] = []

vi.mock('../../persistence/profile-state/writer/profile-state-writer-worker-path', () => ({
  resolveProfileStateWriterWorkerPath: () => workerPath
}))

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'orcad-usage-sharing-writer-'))
  workerPath = join(root, 'profile-state-writer-worker-entry.cjs')
  await build({
    entryPoints: ['src/main/persistence/profile-state/writer/profile-state-writer-worker-entry.ts'],
    outfile: workerPath,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    logLevel: 'silent'
  })
})

afterEach(() => {
  setDesktopCoreWslStartup(undefined)
  vi.unstubAllEnvs()
  for (const path of userDataPaths.splice(0)) {
    rmSync(path, { recursive: true, force: true })
  }
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

function newUserData(): string {
  const path = mkdtempSync(join(tmpdir(), 'orcad-usage-sharing-'))
  userDataPaths.push(path)
  installFakeAppEnvironment({ getPath: () => path })
  return path
}

async function openThenClose<T>(userDataPath: string, read: (store: Store) => T): Promise<T> {
  const { store } = await createOrcadProfileStateStartup(userDataPath)
  const value = read(store)
  await store.flushAsync()
  await store.freezeWritesAsync()
  return value
}

/** The desktop's backend core opens profiles through the same startup, with its WSL steps set. */
function openAsDesktop(): void {
  setDesktopCoreWslStartup({
    beforeDriveAnswers: async () => {},
    beforeStore: async () => {},
    afterDrives: async () => {}
  })
}

it('stores no usage-sharing choice for a new server profile, and a desktop still applies its default', async () => {
  const userDataPath = newUserData()
  for (const name of ['CI', 'GITHUB_ACTIONS', 'DO_NOT_TRACK', 'ORCA_TELEMETRY_DISABLED']) {
    vi.stubEnv(name, undefined)
  }
  const first = await openThenClose(userDataPath, (store) => store.getSettings())
  expect(first.telemetry).not.toHaveProperty('optedIn')
  expect(resolveConsent(first).effective).toBe('pending_banner')

  const restarted = await openThenClose(userDataPath, (store) => store.getSettings().telemetry)
  expect(restarted).toEqual(first.telemetry)

  openAsDesktop()
  const desktop = await openThenClose(userDataPath, (store) => store.getSettings().telemetry)
  expect(desktop).toEqual({ ...first.telemetry, optedIn: true })

  // Once saved, a choice survives a server opening the profile again.
  setDesktopCoreWslStartup(undefined)
  expect(await openThenClose(userDataPath, (store) => store.getSettings().telemetry?.optedIn)).toBe(
    true
  )
})

it('keeps the desktop default when the desktop backend core creates the profile', async () => {
  openAsDesktop()
  const optedIn = await openThenClose(
    newUserData(),
    (store) => store.getSettings().telemetry?.optedIn
  )
  expect(optedIn).toBe(true)
})
