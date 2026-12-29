import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { ProjectConfig } from '#shared/project/project-types'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { eraseRpcMethods, type RpcContext } from '../../runtime/rpc/core'
import { PROJECT_RUNTIME_METHODS } from '../../runtime/rpc/methods/projects/project-runtime-rpc-methods'
import { ProjectUpdate } from '#shared/rpc-contract/projects/project-runtime-params'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import { isPlainRecord } from '#shared/validation/plain-record'
import { resolveProjectRuntimeContext } from '../../runtime/project-context/project-runtime-context-resolver'
import { wslMoveCutoverFixture } from '../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { heavyWslMoverProfile } from '../__fixtures__/wsl-mover/wsl-mover-heavy-profile'
import { wslMoverPaths } from '../__fixtures__/wsl-mover/wsl-mover-profile-rows'
import type { Store } from '../loading-store/store'
import {
  closeTestStores,
  createStore,
  readDataFile,
  testState,
  withPlatform,
  writeDataFile
} from '../persistence-test-harness'
import { applyWslMoveHostSessionSeed } from './desktop-state/wsl-move-main-rewrite-stores'
import { copyMovedProjectConfigToWslHost } from './desktop-state/wsl-move-project-config'
import { wslMoveRewriteScope } from './desktop-state/wsl-move-rewrite-scope'
import { exportWslMoveManifest } from './manifest-scope/wsl-move-manifest-export'
import { createUncToLinuxPathRewriter } from './manifest-scope/wsl-move-path-rewriter'
import { projectWslMoveState } from './manifest-scope/wsl-move-state-projection'

const HOST = 'wsl:Ubuntu'
const HOST_ID = 'runtime:wsl%3AUbuntu' as const
const REPOS = ['repo-a', 'repo-b']
const UNC = '\\\\wsl.localhost\\Ubuntu\\home\\dev'
const APP = `repo-a::${UNC}\\app`
const now = (): Date => new Date(Date.UTC(2026, 11, 1))

let root = ''
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-wsl-lossless-'))
})
afterEach(async () => {
  await closeTestStores()
  rmSync(root, { recursive: true, force: true })
})

/** Every known loss. A new entry needs a reason; a fixed one must go. */
const KNOWN_GAPS = {
  'projects > 0 > config > secretDeclarations': 'A required one would stop chats that work today.',
  'projects > 0 > configUpdatedAt': 'Stamped by the host.',
  'projects > 0 > members': 'Name folders of the old host.',
  'projects > 0 > shortCode': 'Not moved; no screen reads it.',
  'projects > 0 > updatedAt': 'Stamped by the host.',
  'session > activeWorktreeIdsOnShutdown': 'The host was never shut down with them open.',
  'session > localOnlyScrollbackByTabId': 'Travels as a blob beside the manifest.',
  'session > tabListChangedAtByWorktree': 'A timestamp; not moved.',
  'session > terminalSurfaceTombstonesByPaneKey > tab-2:leaf-x':
    'Guards a terminal of the old host.',
  'session > workspaceDocHistory': 'One list for the whole desktop.'
}

/** Empty in the profile, so not compared here. */
const NOT_COVERED = [
  'automationRuns',
  'automations',
  'crossStoreLineageByChildKey',
  'folderWorkspaces',
  'ui',
  'workspaceLineageByChildKey'
]

const CONFIG: ProjectConfig = {
  envVars: {
    API_URL: 'http://localhost:9',
    WINDOWS_OUT: 'C:\\out',
    CODEX_HOME: 'C:\\Users\\dev\\.codex',
    SSL_CERT_FILE: '///etc/ssl/ca.crt'
  },
  disabledSkills: { deploy: true },
  instructionsPath: 'AGENTS.md',
  agentDefaults: { agent: 'codex' },
  mcpServers: { docs: { url: 'http://localhost:7' } },
  secretConnectors: { onepassword: { enabled: true } },
  secretDeclarations: [{ name: 'TOKEN', required: true }]
}

function openStore(side: 'desktop' | 'host', profile: Partial<PersistedState> = {}): Store {
  testState.dir = join(root, side)
  writeDataFile({ ...getDefaultPersistedState('/home/dev'), ...profile })
  return createStore()
}

async function savedState(side: 'desktop' | 'host', store: Store) {
  await store.flushAsync()
  testState.dir = join(root, side)
  return readDataFile()
}

function openDesktop(): Store {
  const { state, session } = heavyWslMoverProfile(wslMoverPaths('source'))
  const [app, lib] = state.repos
  const desktop = openStore('desktop', {
    ...state,
    projects: [],
    repos: [
      {
        ...app,
        kind: 'git',
        repoIcon: { type: 'emoji', emoji: 'x' },
        worktreeBaseRef: 'origin/dev',
        worktreeBasePath: `${UNC}\\trees`,
        hookSettings: {
          mode: 'override',
          setupRunPolicy: 'run-by-default',
          setupAgentStartupPolicy: 'start-immediately',
          commandSourcePolicy: 'local-only',
          scripts: { setup: 'make', archive: 'rm' }
        },
        issueSourcePreference: 'upstream',
        forkSyncMode: 'ask',
        gitRemoteIdentity: {
          canonicalKey: 'github.com/o/r',
          remoteName: 'origin',
          remoteUrl: 'git@github.com:o/r.git'
        },
        forgottenWorktreePaths: [`${UNC}\\gone`],
        symlinkPaths: ['.env'],
        projectGroupId: 'group'
      },
      lib
    ],
    projectGroups: [
      {
        id: 'group',
        name: 'Group',
        parentPath: UNC,
        parentGroupId: null,
        createdFrom: 'manual',
        tabOrder: 1,
        isCollapsed: true,
        color: '#111111',
        createdAt: 1,
        updatedAt: 1
      }
    ],
    sparsePresetsByRepo: {
      'repo-a': [
        { id: 'sp', repoId: 'repo-a', name: 'P', directories: ['src'], createdAt: 1, updatedAt: 1 }
      ]
    },
    retiredWorktreeNamesByRepo: { 'repo-a': { exhaustedTiers: 0, names: ['orca'] } },
    mobileClientTabSelectionsByDeviceId: {
      phone: {
        [APP]: {
          activeTabId: 'tab-1',
          activeGroupId: 'group-1',
          activeTabIdByGroupId: { 'group-1': 'tab-1' }
        }
      }
    },
    workspaceSession: {
      ...getDefaultPersistedState('/home/dev').workspaceSession,
      ...session,
      tabListChangedAtByWorktree: { [APP]: 11 }
    }
  })
  const projectId = desktop.getProjectHostSetups().find((row) => row.repoId === 'repo-a')!.projectId
  desktop.updateProject(projectId, {
    shortCode: 'APP',
    members: [{ id: 'm', displayName: 'app', kind: 'git', repoId: 'repo-a' }],
    config: CONFIG
  })
  return desktop
}

/** Moves both repos into a fresh host store and journals the commit, as the desktop does. */
function moveToHost(desktop: Store) {
  const host = openStore('host')
  const { manifest, blockers } = exportWslMoveManifest(desktop, {
    migrationId: 'm1',
    now,
    distro: 'Ubuntu',
    destinationEnvironmentId: HOST,
    generation: 1,
    repoIds: REPOS,
    folderWorkspaceIds: []
  })
  expect(blockers).toEqual([])
  host.parts.orcadCatalogImports.stageOrcadMigrationCatalog(manifest, { now })
  host.parts.orcadCatalogImports.commitStagedOrcadMigrationCatalog(manifest, { now })
  const base = wslMoveCutoverFixture('m1', 'destination-committed', {}, { repoIds: REPOS })
  const cutover = {
    ...base,
    manifest: { ...manifest, source: base.manifest.source },
    manifestSha256: manifest.manifestSha256
  }
  seedWslMoveCutover(root, cutover)
  return { host, cutover }
}

/** The host's own `project.list` and `project.update` handler; `onUpdate` runs as an update arrives. */
function hostApi(host: Store, onUpdate = () => {}) {
  const update = eraseRpcMethods(PROJECT_RUNTIME_METHODS).find(
    ({ name }) => name === 'project.update'
  )!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the config-only update reads just these members of the runtime.
  const context = {
    runtime: {
      parts: { host: { requireStore: () => host } },
      listProjects: () => host.getProjects(),
      updateProject: (...args: Parameters<Store['updateProject']>) => host.updateProject(...args)
    }
  } as unknown as RpcContext
  const calls: string[] = []
  const call = async (method: string, params: unknown): Promise<RuntimeRpcResponse<unknown>> => {
    calls.push(method)
    const answer = (result: unknown) => ({
      id: '1',
      ok: true as const,
      result: JSON.parse(JSON.stringify(result)),
      _meta: { runtimeId: 'host' }
    })
    if (method === 'project.list') {
      return answer({ projects: host.getProjects() })
    }
    onUpdate()
    return answer(await update.handler(ProjectUpdate.parse(params), context))
  }
  return { calls, call, hostSupports: async () => 'supported' as const }
}

function lossesBetween(before: unknown, after: unknown, at = ''): string[] {
  if (before === undefined || JSON.stringify(before) === JSON.stringify(after)) {
    return []
  }
  if (isPlainRecord(before) && isPlainRecord(after)) {
    return Object.keys(before).flatMap((key) =>
      lossesBetween(before[key], after[key], at ? `${at} > ${key}` : key)
    )
  }
  if (Array.isArray(before) && Array.isArray(after) && before.length === after.length) {
    return before.flatMap((row, index) => lossesBetween(row, after[index], `${at} > ${index}`))
  }
  return [at]
}

const emptyFields = (state: unknown): string[] =>
  Object.entries(isPlainRecord(state) ? state : {}).flatMap(([field, value]) =>
    Object.keys(Object(value)).length === 0 ? [field] : []
  )

it('a moved project keeps everything on its WSL host except the gaps listed here', async () => {
  const desktop = openDesktop()
  const before = await savedState('desktop', desktop)
  const sourceSession = desktop.getWorkspaceSession()
  const { host, cutover } = moveToHost(desktop)
  await copyMovedProjectConfigToWslHost(root, HOST, () => desktop.getProjects(), hostApi(host))
  applyWslMoveHostSessionSeed(
    desktop,
    cutover,
    wslMoveRewriteScope({
      cutover,
      destinationHostId: HOST_ID,
      rewritePath: createUncToLinuxPathRewriter('Ubuntu'),
      recordSeededHostWorkspaceIds: () => {}
    }),
    new Set()
  )
  const scope = {
    distro: 'Ubuntu',
    repoIds: new Set(REPOS),
    folderWorkspaceIds: new Set<string>(),
    ownerHostId: 'local' as const
  }
  const saved = projectWslMoveState(
    { state: before, session: sourceSession },
    { ...scope, hostAliases: ['local'] }
  )
  expect(emptyFields(saved)).toEqual(NOT_COVERED)
  const losses = lossesBetween(
    saved,
    projectWslMoveState(
      { state: await savedState('host', host), session: desktop.getWorkspaceSession(HOST_ID) },
      { ...scope, hostAliases: ['local', HOST_ID, HOST] }
    )
  )
  expect(losses).toEqual(Object.keys(KNOWN_GAPS))
})

it('gives a WSL host the settings of the projects moved to it, once, and no agent folder on a Windows disk', async () => {
  const desktop = openDesktop()
  const { host } = moveToHost(desktop)
  const api = hostApi(host)
  const copy = (environmentId = HOST) =>
    copyMovedProjectConfigToWslHost(root, environmentId, () => desktop.getProjects(), api)

  await copy('some-paired-server')
  expect(api.calls).toEqual([])

  await copy()
  expect(api.calls).toEqual(['project.list', 'project.update'])
  const context = await withPlatform('linux', () =>
    resolveProjectRuntimeContext({
      store: host,
      repoId: 'repo-a',
      principal: { kind: 'user-terminal' },
      resolveSecrets: async () => ({ ready: true, entries: [], resolvedEnv: {} })
    })
  )
  expect(context.env).toEqual({
    API_URL: 'http://localhost:9',
    WINDOWS_OUT: 'C:\\out',
    SSL_CERT_FILE: '///etc/ssl/ca.crt'
  })
  const { secretDeclarations: _, ...given } = CONFIG
  expect(context.project?.config).toEqual(given)

  host.updateProject(context.project!.id, { config: { envVars: {} } })
  await copy()
  expect(api.calls).toEqual(['project.list', 'project.update', 'project.list'])
  expect(host.getProjects().find((row) => row.id === context.project!.id)?.config).toEqual({
    envVars: {}
  })
})

it('never replaces settings saved on the host while the copy runs, and asks nothing of an older host', async () => {
  const desktop = openDesktop()
  const { host } = moveToHost(desktop)
  const saved = { envVars: { FROM: 'host' } }
  const { id } = host.getProjects().find((row) => row.sourceRepoIds.includes('repo-a'))!
  const api = hostApi(host, () => host.updateProject(id, { config: saved }))
  const copy = (
    hostSupports: Parameters<typeof copyMovedProjectConfigToWslHost>[3]['hostSupports']
  ) =>
    copyMovedProjectConfigToWslHost(root, HOST, () => desktop.getProjects(), {
      ...api,
      hostSupports
    })

  await copy(async () => 'unsupported')
  await copy(async () => 'unknown')
  expect(api.calls).toEqual([])

  await copy(api.hostSupports)
  expect(api.calls).toEqual(['project.list', 'project.update'])
  expect(host.getProjects().find((row) => row.id === id)?.config).toEqual(saved)
})
