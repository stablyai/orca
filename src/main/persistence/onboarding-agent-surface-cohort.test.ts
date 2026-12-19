import { build } from 'esbuild'
import type * as crypto from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { getDefaultWorkspaceSession } from '../../shared/orca-profiles/constants'
import { profileStateDatabaseFile } from '../../shared/orca-profiles/profile-state-storage-paths'
import { getOrcaProfileDataFile } from '../orca-profiles/profile-storage-paths'
import { createInitialHomeProject } from './loading-store/profile-loading/initial-home-workspace'
import { initializeNewOrcaProfileState } from '../orca-profiles/storage/new-profile-state'
import { sanitizeRendererSettingsUpdate } from '../ipc/settings/renderer-settings-update'
import { experimentCohortProps } from '../telemetry/experiment-cohort-props'
import { commonPropsSchema, validate } from '../telemetry/validator'
import type { Store } from './loading-store/store'
import { initDataPath } from './loading-store/user-data-path'
import { readPersistedState } from './persistence-test-harness'
import { profileStateLegacyBackupPath } from './profile-state/legacy-json/profile-state-legacy-backup-path'
import { updateAgentHookSettingsFromProfileState } from './profile-state/offline-access/profile-state-offline-settings'
import { bootstrapProfileStateAuthority } from './profile-state/startup/profile-state-authority-bootstrap'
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

it('reuses the Home a launch reserved before it died without saving', async () => {
  const options = { ...profile(), initializeHomeWorkspace: true }
  const projects = join(dirname(options.dataFile), 'orca', 'projects')
  const reservation = `${options.databaseFile}.initial-home`
  const first = await createInitialHomeProject(reservation)
  expect(first?.path).toBe(join(projects, 'Home'))

  const relaunched = await start(options)
  expect(relaunched.getRepos()[0]?.path).toBe(first?.path)
  expect(readdirSync(projects)).toEqual(['Home'])

  // A reserved folder that gained files is never adopted.
  writeFileSync(join(projects, 'Home', 'private.txt'), 'existing')
  expect((await createInitialHomeProject(reservation))?.path).toBe(join(projects, 'Home 2'))
})

it('opens the home directory when no Home folder can be created', async () => {
  const home = join(dirname(profile().dataFile), 'missing')
  installFakeAppEnvironment({ getPath: () => home })
  expect(await createInitialHomeProject()).toMatchObject({
    kind: 'folder',
    path: home,
    displayName: '~'
  })
  expect(existsSync(home)).toBe(false)
})

it('keeps a fresh workspace outside a redirected projects directory', async () => {
  const options = { ...profile(), initializeHomeWorkspace: true }
  const home = dirname(options.dataFile)
  const target = join(home, 'elsewhere')
  mkdirSync(target)
  mkdirSync(join(home, 'orca'))
  symlinkSync(target, join(home, 'orca', 'projects'), 'junction')
  mkdirSync(join(home, 'Orca Home'))

  const fresh = await start(options)
  const path = join(home, 'Orca Home 2')
  expect(fresh.getRepos()[0]).toMatchObject({ kind: 'folder', path })
  expect(readdirSync(path)).toEqual([])
  expect(readdirSync(target)).toEqual([])
})

it('does not create projects inside an existing Orca checkout', async () => {
  const options = { ...profile(), initializeHomeWorkspace: true }
  const home = dirname(options.dataFile)
  const checkout = join(home, 'orca')
  mkdirSync(checkout)
  writeFileSync(join(checkout, '.git'), 'gitdir: ../main/.git/worktrees/orca')

  const fresh = await start(options)
  expect(fresh.getRepos()[0]?.path).toBe(join(home, 'Orca Home'))
  expect(readdirSync(checkout)).toEqual(['.git'])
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

it('leaves a saved empty profile empty without creating a Home directory', async () => {
  const options = profile()
  await close(await start(options))
  const reopened = await start({ ...options, initializeHomeWorkspace: true })
  expect(reopened.getRepos()).toEqual([])
  expect(existsSync(join(dirname(options.dataFile), 'orca'))).toBe(false)
})

it('enrolls once with a forced background E2E identity and inherits both across profiles', async () => {
  const options = { ...profile(), onboardingAgentSurfaceLaunch: 'background' as const }
  vi.stubEnv('ORCA_E2E_HEADLESS', '1')
  vi.stubEnv('ORCA_E2E_ONBOARDING_AGENT_SURFACE_ARM', 'treatment')
  const fresh = await start(options)
  const first = fresh.getSettings().telemetry
  expect(first?.onboardingAgentSurfaceCohort).toBe('treatment')
  await close(fresh)

  vi.stubEnv('ORCA_E2E_ONBOARDING_AGENT_SURFACE_ARM', 'control')
  const reopened = await start(options)
  expect(reopened.getSettings().telemetry).toEqual(first)
  await close(reopened)

  const root = dirname(options.dataFile)
  await initializeNewOrcaProfileState('secondary', first, root)
  const inherited = readPersistedState(getOrcaProfileDataFile('secondary', root), 'secondary')
  expect(inherited.settings.telemetry).toMatchObject({
    installId: first?.installId,
    onboardingAgentSurfaceCohort: 'treatment'
  })
})

it('ignores a forced arm outside main E2E mode', async () => {
  vi.stubEnv('ORCA_E2E_HEADLESS', undefined)
  vi.stubEnv('ORCA_E2E_USER_DATA_DIR', undefined)
  vi.stubEnv('ORCA_E2E_ONBOARDING_AGENT_SURFACE_ARM', 'treatment')
  const store = await start(profile())
  expect(store.getSettings().telemetry?.onboardingAgentSurfaceCohort).toBe('control')
})

it('keeps a fresh background identity unassigned on later interactive startup', async () => {
  const options = profile()
  vi.stubEnv('ORCA_E2E_HEADLESS', undefined)
  vi.stubEnv('ORCA_E2E_USER_DATA_DIR', undefined)
  vi.stubEnv('ORCA_E2E_ONBOARDING_AGENT_SURFACE_ARM', 'treatment')
  const background = await start({ ...options, onboardingAgentSurfaceLaunch: 'background' })
  const initial = background.getSettings().telemetry
  expect(initial?.installId).toMatch(/^[\da-f-]{36}$/)
  expect(initial?.onboardingAgentSurfaceCohort).toBeUndefined()
  await close(background)

  const desktop = await start(options)
  expect(desktop.getSettings().telemetry).toEqual(initial)
})

it('commits an ordinary renderer setting with the original telemetry identity and consent', async () => {
  const options = profile()
  const store = await start(options)
  const original = store.getSettings().telemetry!
  store.updateSettings(
    sanitizeRendererSettingsUpdate({
      showMenuBarIcon: false,
      telemetry: {
        ...original,
        installId: 'renderer-id',
        optedIn: false,
        onboardingAgentSurfaceCohort: 'treatment'
      }
    })
  )
  await close(store)
  const { settings } = readPersistedState(options.dataFile, options.profileId)
  expect(settings.showMenuBarIcon).toBe(false)
  expect(settings.telemetry).toEqual(original)
})

it.each(['cli', 'orcad', 'serve', 'legacy JSON', 'legacy JSON recovery'])(
  'leaves %s first profiles unassigned on interactive startup',
  async (firstWriter) => {
    const options = profile()
    if (firstWriter === 'cli') {
      updateAgentHookSettingsFromProfileState(options, true)
    } else if (firstWriter === 'legacy JSON') {
      writeFileSync(options.dataFile, JSON.stringify({ settings: { theme: 'dark' } }))
    } else if (firstWriter === 'legacy JSON recovery') {
      writeFileSync(options.dataFile, '{')
      writeFileSync(
        profileStateLegacyBackupPath(options.dataFile, 0),
        JSON.stringify({
          settings: { telemetry: { installId: '', onboardingAgentSurfaceCohort: 'treatment' } }
        })
      )
    } else {
      const first = await start({
        ...options,
        runtime: firstWriter === 'orcad' ? 'orcad' : 'desktop',
        storageAuthority: 'runtime'
      })
      expect(first.getSettings().telemetry?.onboardingAgentSurfaceCohort).toBeUndefined()
      await close(first)
    }
    const desktop = await start(options)
    expect(desktop.getSettings().telemetry?.installId).toBeTruthy()
    expect(desktop.getSettings().telemetry?.onboardingAgentSurfaceCohort).toBeUndefined()
  }
)

it('enrolls a first boot that published its empty database but never committed', async () => {
  const options = profile()
  vi.stubEnv('ORCA_E2E_HEADLESS', undefined)
  vi.stubEnv('ORCA_E2E_USER_DATA_DIR', undefined)
  // What an interrupted first launch leaves: the empty revision-0 database, and no commit.
  bootstrapProfileStateAuthority({
    ...options,
    allowEmptyProfileState: true,
    verifyBootstrapReadIntegrity: false
  }).authority?.close()
  const first = await start(options)
  const enrolled = first.getSettings().telemetry
  expect(enrolled?.installId).toMatch(/^[\da-f-]{36}$/)
  expect(enrolled?.onboardingAgentSurfaceCohort).toBe('control')
  await close(first)

  // Once committed, the arm is never drawn again, even by an assigner that would pick the other one.
  vi.stubEnv('ORCA_E2E_HEADLESS', '1')
  vi.stubEnv('ORCA_E2E_ONBOARDING_AGENT_SURFACE_ARM', 'treatment')
  const reopened = await start(options)
  expect(reopened.getSettings().telemetry).toEqual(enrolled)
})

it('keeps a valid arm during consent migration and clears it when its ID is replaced', async () => {
  for (const installId of ['a'.repeat(64), 'b'.repeat(65)]) {
    const options = profile()
    writeFileSync(
      options.dataFile,
      JSON.stringify({
        settings: { telemetry: { installId, onboardingAgentSurfaceCohort: 'control' } }
      })
    )
    const store = await start(options)
    const telemetry = store.getSettings().telemetry
    if (installId.length === 64) {
      expect(telemetry?.installId).toBe(installId)
      expect(telemetry?.onboardingAgentSurfaceCohort).toBe('control')
    } else {
      expect(telemetry?.installId).toMatch(/^[\da-f-]{36}$/)
      expect(telemetry?.onboardingAgentSurfaceCohort).toBeUndefined()
    }
    await close(store)
  }
})

it('validates the arm as common metadata and keeps outcome payload schemas intact', async () => {
  const store = await start(profile())
  const original = store.getSettings().telemetry!
  const common = {
    app_version: '1.0.0',
    install_id: original.installId,
    session_id: 'session-1',
    platform: 'darwin',
    arch: 'arm64',
    os_release: 'test',
    orca_channel: 'rc'
  }
  for (const arm of ['control', 'treatment', undefined, 'invalid']) {
    const telemetry = { ...original }
    Reflect.set(telemetry, 'onboardingAgentSurfaceCohort', arm)
    store.updateSettings({ telemetry })
    const props = experimentCohortProps(store)
    expect(commonPropsSchema.safeParse({ ...common, ...props }).success).toBe(true)
    if (arm === 'control' || arm === 'treatment') {
      expect(props.onboarding_agent_surface_v1).toBe(arm)
    } else {
      expect(props).not.toHaveProperty('onboarding_agent_surface_v1')
    }
  }
  expect(validate('onboarding_completed', { path: 'workspace', total_duration_ms: 10 }).ok).toBe(
    true
  )
  expect(
    validate('agent_started', {
      agent_kind: 'claude-code',
      backend: 'structured',
      launch_source: 'unknown',
      request_kind: 'new',
      nth_repo_added: 0
    }).ok
  ).toBe(true)
})
