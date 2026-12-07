import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { validateWorkerLifecyclePolicySnapshot } from './worker-lifecycle-policy-snapshot'

type Source = Record<string, unknown>
type Layer = {
  name: Source
  version: string
  config: Record<string, unknown>
  disabledReason?: string
}
type Snapshot = {
  config: Record<string, unknown>
  origins: Record<string, { name: Source; version: string }>
  layers: Layer[]
}

const directories: string[] = []
const unmanaged = { supportsIndependentSpeedModes: true, requirements: null }
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function fixture() {
  const directory = realpathSync(mkdtempSync(join(process.cwd(), '.worker-policy-snapshot-')))
  directories.push(directory)
  const paths = ['system', 'user', 'project'].map((name) => {
    const folder = join(directory, name, '.codex')
    mkdirSync(folder, { recursive: true })
    const path = join(folder, 'config.toml')
    writeFileSync(path, '')
    return path
  })
  const user = { type: 'user', file: paths[1], profile: null }
  const session = { type: 'sessionFlags' }
  const snapshot: Snapshot = {
    config: {
      approval_policy: 'on-request',
      sandbox_mode: 'workspace-write',
      approvals_reviewer: 'user',
      sandbox_workspace_write: {
        writable_roots: [],
        network_access: false,
        exclude_tmpdir_env_var: false,
        exclude_slash_tmp: false
      },
      default_permissions: null,
      permissions: null,
      mcp_servers: { ordinary_tool: { command: '/usr/bin/true' } },
      model: 'fixture-model',
      project_root_markers: ['.git'],
      allow_login_shell: true
    },
    origins: {
      approval_policy: { name: session, version: 'session-version' },
      model: { name: user, version: 'user-version' }
    },
    layers: [
      {
        name: session,
        version: 'session-version',
        config: {
          approval_policy: 'on-request',
          sandbox_mode: 'workspace-write',
          sandbox_workspace_write: { network_access: false },
          approvals_reviewer: 'user'
        }
      },
      {
        name: { type: 'project', dotCodexFolder: join(directory, 'project', '.codex') },
        version: 'project-version',
        config: {}
      },
      { name: user, version: 'user-version', config: { model: 'fixture-model' } },
      { name: { type: 'system', file: paths[0] }, version: 'system-version', config: {} }
    ]
  }
  return { directory, paths, snapshot }
}

describe('worker lifecycle effective Codex policy boundary', () => {
  it('accepts supported effective settings from inspected host, project and session sources', async () => {
    const { paths, snapshot } = fixture()
    await expect(
      validateWorkerLifecyclePolicySnapshot(snapshot, unmanaged, paths)
    ).resolves.toBeUndefined()
  })

  it('accepts inspected absent system and user files only as empty layers', async () => {
    const { directory, paths, snapshot } = fixture()
    const absentSystem = join(directory, 'absent-system', 'config.toml')
    const absentUser = join(directory, 'absent-user', 'config.toml')
    snapshot.layers[2] = {
      name: { type: 'user', file: absentUser, profile: null },
      version: 'empty-user-version',
      config: {}
    }
    snapshot.layers[3] = {
      name: { type: 'system', file: absentSystem },
      version: 'empty-system-version',
      config: {}
    }
    delete snapshot.origins.model
    await expect(
      validateWorkerLifecyclePolicySnapshot(snapshot, unmanaged, [
        ...paths,
        absentSystem,
        absentUser
      ])
    ).resolves.toBeUndefined()

    snapshot.layers[2].config = { model: 'unexpected-file-content' }
    await expect(
      validateWorkerLifecyclePolicySnapshot(snapshot, unmanaged, [
        ...paths,
        absentSystem,
        absentUser
      ])
    ).rejects.toThrow()
    snapshot.layers[2].config = {}
    snapshot.origins.model = { name: snapshot.layers[2].name, version: 'empty-user-version' }
    await expect(
      validateWorkerLifecyclePolicySnapshot(snapshot, unmanaged, [
        ...paths,
        absentSystem,
        absentUser
      ])
    ).rejects.toThrow()
  })

  it('rejects missing project layers, relative source paths and filesystem errors other than absence', async () => {
    const { directory, paths, snapshot } = fixture()
    const absentProject = join(directory, 'absent-project', '.codex')
    const missingProjectLayer = {
      name: { type: 'project', dotCodexFolder: absentProject },
      version: 'missing-project-version',
      config: {}
    }
    await expect(
      validateWorkerLifecyclePolicySnapshot(
        { ...snapshot, layers: [...snapshot.layers, missingProjectLayer] },
        unmanaged,
        [...paths, join(absentProject, 'config.toml')]
      )
    ).rejects.toThrow()
    await expect(
      validateWorkerLifecyclePolicySnapshot(
        {
          ...snapshot,
          layers: [
            ...snapshot.layers,
            {
              name: { type: 'user', file: relative(process.cwd(), paths[1]), profile: null },
              version: 'relative-version',
              config: {}
            }
          ]
        },
        unmanaged,
        paths
      )
    ).rejects.toThrow()
    const notDirectory = join(paths[0], 'config.toml')
    await expect(
      validateWorkerLifecyclePolicySnapshot(
        {
          ...snapshot,
          layers: [
            ...snapshot.layers,
            { name: { type: 'system', file: notDirectory }, version: 'invalid-version', config: {} }
          ]
        },
        unmanaged,
        [...paths, notDirectory]
      )
    ).rejects.toThrow()
  })

  it('rejects managed or unknown layers even with null requirements and harmless effective settings', async () => {
    const { paths, snapshot } = fixture()
    for (const name of [
      { type: 'enterpriseManaged', id: 'fixture-layer', name: 'Fixture managed configuration' },
      { type: 'mdm', domain: 'com.openai.codex', key: 'config_toml_base64' },
      { type: 'legacyManagedConfigTomlFromFile', file: paths[0] },
      { type: 'legacyManagedConfigTomlFromMdm' },
      { type: 'futureManagedLayer' }
    ]) {
      await expect(
        validateWorkerLifecyclePolicySnapshot(
          {
            ...snapshot,
            layers: [...snapshot.layers, { name, version: 'managed-version', config: {} }]
          },
          unmanaged,
          paths
        )
      ).rejects.toThrow()
      await expect(
        validateWorkerLifecyclePolicySnapshot(
          {
            ...snapshot,
            origins: { ...snapshot.origins, model: { name, version: 'managed-version' } }
          },
          unmanaged,
          paths
        )
      ).rejects.toThrow()
    }
  })

  it('rejects extra writable roots in a lower layer even when the effective override hides them', async () => {
    const { directory, paths, snapshot } = fixture()
    snapshot.layers[2].config.sandbox_workspace_write = {
      writable_roots: [join(directory, 'host-state')]
    }
    snapshot.layers[0].config.sandbox_workspace_write = {
      writable_roots: [],
      network_access: false
    }
    await expect(
      validateWorkerLifecyclePolicySnapshot(snapshot, unmanaged, paths)
    ).rejects.toThrow()
  })

  it('rejects uninspected sources in layers and origins, including nonexistent paths', async () => {
    const { directory, paths, snapshot } = fixture()
    const uninspected = join(directory, 'uninspected.toml')
    writeFileSync(uninspected, '')
    for (const file of [uninspected, join(directory, 'never-inspected.toml')]) {
      const name = { type: 'user', file, profile: null }
      await expect(
        validateWorkerLifecyclePolicySnapshot(
          { ...snapshot, layers: [...snapshot.layers, { name, version: 'other', config: {} }] },
          unmanaged,
          [...paths, join(directory, 'different-absent.toml')]
        )
      ).rejects.toThrow()
      await expect(
        validateWorkerLifecyclePolicySnapshot(
          { ...snapshot, origins: { ...snapshot.origins, model: { name, version: 'other' } } },
          unmanaged,
          paths
        )
      ).rejects.toThrow()
    }
  })

  it('rejects reserved MCP collisions in disabled layers and in the effective configuration', async () => {
    const { paths, snapshot } = fixture()
    const reserved = { orca_worker_lifecycle: { enabled: false } }
    snapshot.layers[1].disabledReason = 'Project configuration is not trusted'
    snapshot.layers[1].config = { mcp_servers: reserved }
    await expect(validateWorkerLifecyclePolicySnapshot(snapshot, unmanaged, paths)).rejects.toThrow(
      'collides'
    )
    snapshot.layers[1].config = {}
    snapshot.config.mcp_servers = reserved
    await expect(validateWorkerLifecyclePolicySnapshot(snapshot, unmanaged, paths)).rejects.toThrow(
      'collides'
    )
  })

  it('rejects a new permissions backend or permission-expanding effective policy', async () => {
    const { paths, snapshot } = fixture()
    for (const config of [
      { ...snapshot.config, default_permissions: 'custom' },
      { ...snapshot.config, permissions: { custom: { filesystem: { ':root': 'write' } } } },
      { ...snapshot.config, sandbox_mode: 'danger-full-access' },
      { ...snapshot.config, approval_policy: 'never' },
      { ...snapshot.config, approvals_reviewer: 'auto_review' },
      {
        ...snapshot.config,
        sandbox_workspace_write: {
          writable_roots: [],
          network_access: true,
          exclude_tmpdir_env_var: false,
          exclude_slash_tmp: false
        }
      }
    ]) {
      await expect(
        validateWorkerLifecyclePolicySnapshot({ ...snapshot, config }, unmanaged, paths)
      ).rejects.toThrow()
    }
    snapshot.layers[2].config = { permissions_backend: 'future-backend' }
    await expect(
      validateWorkerLifecyclePolicySnapshot(snapshot, unmanaged, paths)
    ).rejects.toThrow()
  })

  it('rejects incomplete inspection responses and any configured requirements', async () => {
    const { paths, snapshot } = fixture()
    for (const requirements of [
      null,
      {},
      { requirements: null },
      { supportsIndependentSpeedModes: true, requirements: {} },
      {
        supportsIndependentSpeedModes: true,
        requirements: { allowedSandboxModes: ['workspace-write'] }
      }
    ]) {
      await expect(
        validateWorkerLifecyclePolicySnapshot(snapshot, requirements, paths)
      ).rejects.toThrow()
    }
    await expect(
      validateWorkerLifecyclePolicySnapshot({ ...snapshot, layers: undefined }, unmanaged, paths)
    ).rejects.toThrow()
    snapshot.layers[2].name = { type: 'user', file: paths[1], profile: 'custom' }
    await expect(
      validateWorkerLifecyclePolicySnapshot(snapshot, unmanaged, paths)
    ).rejects.toThrow()
  })
})
