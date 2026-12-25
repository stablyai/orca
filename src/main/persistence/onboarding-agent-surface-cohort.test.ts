import { build } from 'esbuild'
import type * as crypto from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { getDefaultWorkspaceSession } from '../../shared/orca-profiles/constants'
import { profileStateDatabaseFile } from '../../shared/orca-profiles/profile-state-storage-paths'
import type { Store } from './loading-store/store'
import { initDataPath } from './loading-store/user-data-path'
import {
  createProfileStateStoreForStartup,
  type ProfileStateStartupAuthorityOptions
} from './profile-state/startup/profile-state-startup-authority'

let bundleRoot: string
let workerPath: string
const roots = new Set<string>()
const stores = new Set<Store>()

vi.mock('./profile-state/writer/profile-state-writer-worker-path', () => ({
  resolveProfileStateWriterWorkerPath: () => workerPath
}))

vi.mock('node:crypto', async (importOriginal) => ({
  ...(await importOriginal<typeof crypto>()),
  randomInt: () => 0
}))

beforeAll(async () => {
  bundleRoot = mkdtempSync(join(tmpdir(), 'orca-onboarding-writer-'))
  workerPath = join(bundleRoot, 'profile-state-writer-worker-entry.cjs')
  await build({
    entryPoints: ['src/main/persistence/profile-state/writer/profile-state-writer-worker-entry.ts'],
    outfile: workerPath,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    logLevel: 'silent'
  })
})

afterEach(async () => {
  await Promise.all([...stores].map((store) => store.freezeWritesAsync()))
  stores.clear()
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true })
  }
  roots.clear()
  vi.unstubAllEnvs()
})

afterAll(() => rmSync(bundleRoot, { recursive: true, force: true }))

function profile(): ProfileStateStartupAuthorityOptions {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-onboarding-cohort-'))
  roots.add(userDataPath)
  installFakeAppEnvironment({ getPath: () => userDataPath })
  initDataPath()
  return {
    userDataPath,
    profileId: 'onboarding-cohort',
    dataFile: join(userDataPath, 'orca-data.json'),
    databaseFile: profileStateDatabaseFile(userDataPath),
    runtime: 'desktop',
    storageAuthority: 'desktop',
    onboardingAgentSurfaceLaunch: 'interactive'
  }
}

async function start(options: ProfileStateStartupAuthorityOptions): Promise<Store> {
  const { store } = await createProfileStateStoreForStartup(options)
  stores.add(store)
  return store
}

async function close(store: Store): Promise<void> {
  await store.flushAsync()
  await store.freezeWritesAsync()
  stores.delete(store)
}

it('reserves a new Home without adopting existing files or reseeding on restart', async () => {
  const options = { ...profile(), initializeHomeWorkspace: true }
  const projects = join(dirname(options.dataFile), 'orca', 'projects')
  mkdirSync(join(projects, 'Home'), { recursive: true })
  writeFileSync(join(projects, 'Home', 'private.txt'), 'existing')
  const fresh = await start(options)
  const [repo] = fresh.getRepos()
  const path = join(projects, 'Home 2')
  expect(repo).toMatchObject({ kind: 'folder', path })
  expect(readdirSync(path)).toEqual([])
  await close(fresh)

  const reopened = await start(options)
  expect(reopened.getWorkspaceSession('local').activeWorktreeId).toBe(`${repo.id}::${path}`)
  expect(readdirSync(projects).sort()).toEqual(['Home', 'Home 2'])
})

it('preserves the original home folder and active workspace through migration and restart', async () => {
  const options = { ...profile(), initializeHomeWorkspace: true }
  const home = dirname(options.dataFile)
  const repo = {
    id: 'original',
    path: home,
    kind: 'folder',
    displayName: '~',
    addedAt: 1,
    badgeColor: '#737373'
  }
  const session = { activeRepoId: repo.id, activeWorktreeId: `original::${home}` }
  writeFileSync(
    options.dataFile,
    JSON.stringify({
      schemaVersion: 1,
      repos: [repo],
      settings: { workspaceDir: join(home, 'custom') },
      workspaceSession: { ...getDefaultWorkspaceSession(), ...session }
    })
  )

  for (let launch = 0; launch < 2; launch++) {
    const store = await start(options)
    expect(store.getRepos()).toMatchObject([repo])
    expect(store.getWorkspaceSession('local')).toMatchObject(session)
    expect(store.getSettings().workspaceDir).toBe(join(home, 'custom'))
    await close(store)
  }
  expect(existsSync(join(home, 'orca'))).toBe(false)
  expect(existsSync(join(home, 'Orca Home'))).toBe(false)
})
