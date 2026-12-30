import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ProjectSecretBindingSet } from '#shared/rpc-contract/projects/project-runtime-params'
import type { Project } from '#shared/project/project-types'
import { HostProjectSecretBindingStore } from './host-project-secret-binding-store'
import { applyProjectRecordUpdates } from '../../persistence/tracking-repos/project-record-mutations'
import { infisicalConnectorStamp, updateInfisicalHostAuth } from './infisical-host-auth-store'

const SSH_ID = 'git:ssh.bitbucket.org/ws/repo'
const ID = 'git:bitbucket.org/ws/repo'

function hostEnv(projectId: string, name: string, envVarName: string) {
  return { projectId, hostId: 'local', name, value: { kind: 'host-env', envVarName }, updatedAt: 1 }
}

type SavedBinding = { projectId: string; name: string; value: { envVarName?: string } }

describe('HostProjectSecretBindingStore legacy remote re-key', () => {
  it('rejects concurrent connector edits and reports a connector change whose auth write failed', async () => {
    const project: Project = {
      id: 'demo',
      displayName: 'Demo',
      badgeColor: '',
      sourceRepoIds: [],
      createdAt: 1,
      updatedAt: 1,
      config: { envVars: { KEEP: 'concurrent' } }
    }
    const selection = { mode: 'cli-session', profile: 'demo' } as const
    const connector = { enabled: true, infisicalProjectId: 'ref', environment: 'dev', path: '/' }
    const { enabled: _enabled, ...scope } = connector
    const authFile = path.join(dir, 'project-infisical-auth.json')
    const auth = new HostProjectSecretBindingStore(filePath)
    const getProject = () => project
    const updateConnector = (_project: Project, next: typeof connector | undefined) => {
      applyProjectRecordUpdates(
        project,
        {
          config: { ...project.config, secretConnectors: next ? { infisical: next } : {} }
        },
        () => {}
      )
      return project
    }
    const rejectedWrite = async () => {
      throw new Error('test disk failure')
    }
    const save = {
      projectId: project.id,
      ...scope,
      selection,
      updateConnector: true,
      expectedConnectorStamp: infisicalConnectorStamp(project)
    } as const
    await expect(
      updateInfisicalHostAuth(authFile, save, getProject, rejectedWrite, updateConnector)
    ).rejects.toThrow('infisical_connector_saved_auth_write_failed')
    expect(await auth.getInfisicalAuth(project.id, project)).toEqual({
      status: 'unconfigured',
      defaultMode: 'cli-session'
    })
    await expect(auth.setInfisicalAuth(save, getProject, updateConnector)).rejects.toThrow(
      'infisical_connector_conflict'
    )
    expect(project.config?.envVars).toEqual({ KEEP: 'concurrent' })
    await auth.setInfisicalAuth(
      {
        projectId: project.id,
        ...scope,
        selection,
        expectedConnectorStamp: infisicalConnectorStamp(project)
      },
      getProject
    )
    await expect(
      updateInfisicalHostAuth(
        authFile,
        {
          projectId: project.id,
          selection: null,
          updateConnector: true,
          expectedConnectorStamp: infisicalConnectorStamp(project)
        },
        getProject,
        rejectedWrite,
        updateConnector
      )
    ).rejects.toThrow('infisical_disconnected_auth_write_failed')
    expect(await auth.getInfisicalAuth(project.id, project)).toEqual({
      status: 'unconfigured',
      defaultMode: 'cli-session'
    })
    updateConnector(project, connector)
    expect(await auth.getInfisicalAuth(project.id, project)).toEqual({ status: 'stale' })
  })
  let dir: string
  let filePath: string

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-secret-bindings-'))
    filePath = path.join(dir, 'project-secret-bindings.json')
    const bindings = [
      hostEnv(SSH_ID, 'ONLY_SSH', 'FROM_SSH'),
      {
        projectId: SSH_ID,
        hostId: 'local',
        name: 'BOTH',
        value: { kind: 'host-vault', sealedRef: 'sb_old' },
        updatedAt: 1
      },
      hostEnv(ID, 'BOTH', 'KEPT')
    ]
    const sealedBlobs = { sb_old: 'c2VhbGVk' }
    await fs.writeFile(filePath, JSON.stringify({ version: 1, bindings, sealedBlobs }))
  })

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true })
  })

  async function savedFile() {
    const saved = JSON.parse(await fs.readFile(filePath, 'utf8'))
    return {
      rows: saved.bindings.map((entry: SavedBinding) => [
        entry.projectId,
        entry.name,
        entry.value.envVarName
      ]),
      sealedBlobs: saved.sealedBlobs
    }
  }

  it('moves ssh.bitbucket.org bindings to bitbucket.org without overwriting one', async () => {
    const store = new HostProjectSecretBindingStore(filePath)

    const summaries = await store.listSummaries(ID)
    expect(summaries.map((entry) => [entry.name, entry.referenceDisplay])).toEqual([
      ['ONLY_SSH', '$FROM_SSH'],
      ['BOTH', '$KEPT']
    ])

    await store.setBinding({ projectId: ID, name: 'NEW', kind: 'host-env', envVarName: 'NEW' })
    expect((await savedFile()).rows).toEqual([
      [ID, 'ONLY_SSH', 'FROM_SSH'],
      [SSH_ID, 'BOTH', undefined],
      [ID, 'BOTH', 'KEPT'],
      [ID, 'NEW', 'NEW']
    ])
  })

  it('deletes the ssh.bitbucket.org binding a deleted one shadowed, so it cannot come back', async () => {
    const store = new HostProjectSecretBindingStore(filePath)

    expect(await store.deleteBinding(ID, 'BOTH')).toBe(true)

    expect(await savedFile()).toEqual({ rows: [[ID, 'ONLY_SSH', 'FROM_SSH']], sealedBlobs: {} })
    expect((await store.listSummaries(ID)).map((entry) => entry.name)).toEqual(['ONLY_SSH'])
  })

  it('round-trips an Infisical reference with overrides through the binding wire contract', async () => {
    const store = new HostProjectSecretBindingStore(filePath)
    const input = {
      projectId: ' folder:synthetic ',
      name: 'DB_PASSWORD',
      kind: 'infisical',
      secretKey: ' DATABASE_PASSWORD ',
      environment: 'staging',
      path: ' /backend '
    }
    const parsed = ProjectSecretBindingSet.parse(input)
    await store.setBinding(parsed, {
      infisical: { enabled: true, infisicalProjectId: 'infra', environment: 'dev', path: '/' }
    })

    expect(
      await new HostProjectSecretBindingStore(filePath).listSummaries('folder:synthetic')
    ).toEqual([
      {
        kind: 'infisical',
        name: 'DB_PASSWORD',
        referenceDisplay: 'DATABASE_PASSWORD',
        infisicalReference: {
          secretKey: 'DATABASE_PASSWORD',
          environment: 'staging',
          path: '/backend'
        },
        updatedAt: expect.any(Number)
      }
    ])
    expect(ProjectSecretBindingSet.safeParse({ ...input, secretKey: '--all' }).success).toBe(false)
    expect(
      ProjectSecretBindingSet.safeParse({ ...input, secretKey: 'DATABASE_PASSWORD\n' }).success
    ).toBe(false)
    expect(ProjectSecretBindingSet.safeParse({ ...input, token: 'synthetic' }).success).toBe(false)
  })

  it('keeps Infisical session consent on one host and invalidates it after project edits', async () => {
    const project: Project = {
      id: 'folder:synthetic',
      displayName: 'Synthetic',
      badgeColor: '',
      sourceRepoIds: [],
      createdAt: 1,
      updatedAt: 2,
      configUpdatedAt: 2,
      config: {
        secretConnectors: {
          infisical: { enabled: true, infisicalProjectId: 'infra', environment: 'dev', path: '/' }
        }
      }
    }
    const store = new HostProjectSecretBindingStore(filePath)
    const otherHost = new HostProjectSecretBindingStore(
      path.join(dir, 'other-host', 'bindings.json')
    )
    const input = {
      projectId: project.id,
      infisicalProjectId: 'infra',
      environment: 'dev',
      path: '/',
      selection: { mode: 'cli-session', profile: 'demo-eu' }
    } as const
    expect(await store.getInfisicalAuth(project.id, project)).toEqual({
      status: 'legacy',
      selection: { mode: 'machine' }
    })
    await store.setInfisicalAuth(input, () => project)
    expect(
      await new HostProjectSecretBindingStore(filePath).getInfisicalAuth(project.id, project)
    ).toEqual({ status: 'configured', selection: { mode: 'cli-session', profile: 'demo-eu' } })
    expect(await otherHost.getInfisicalAuth(project.id, project)).toEqual({
      status: 'legacy',
      selection: { mode: 'machine' }
    })
    const newHostProject = { ...project, config: undefined }
    applyProjectRecordUpdates(newHostProject, { config: project.config }, () => {}, 3)
    expect(await otherHost.getInfisicalAuth(project.id, newHostProject)).toEqual({
      status: 'unconfigured',
      defaultMode: 'cli-session'
    })
    const remoteProject = structuredClone(project)
    await otherHost.setInfisicalAuth(
      { ...input, selection: { mode: 'machine' } },
      () => remoteProject
    )
    applyProjectRecordUpdates(remoteProject, { config: {} }, () => {}, 3)
    await otherHost.setInfisicalAuth(
      { projectId: project.id, selection: null },
      () => remoteProject
    )
    applyProjectRecordUpdates(remoteProject, { config: project.config }, () => {}, 4)
    expect(await otherHost.getInfisicalAuth(project.id, remoteProject)).toEqual({ status: 'stale' })
    expect(await store.getInfisicalAuth(project.id, project)).toEqual({
      status: 'configured',
      selection: { mode: 'cli-session', profile: 'demo-eu' }
    })
    applyProjectRecordUpdates(
      project,
      { config: { ...project.config, secretDeclarations: [{ name: 'DB_PASSWORD' }] } },
      () => {},
      3
    )
    expect(await store.getInfisicalAuth(project.id, project)).toEqual({
      status: 'configured',
      selection: { mode: 'cli-session', profile: 'demo-eu' }
    })
    const previousConfig = project.config
    applyProjectRecordUpdates(project, { config: {} }, () => {}, 4)
    expect(await store.getInfisicalAuth(project.id, project)).toEqual({
      status: 'unconfigured',
      defaultMode: 'cli-session'
    })
    applyProjectRecordUpdates(project, { config: previousConfig }, () => {}, 5)
    expect(await store.getInfisicalAuth(project.id, project)).toEqual({
      status: 'stale'
    })
    await expect(
      store.setInfisicalAuth({ ...input, infisicalProjectId: 'wrong-target' }, () => project)
    ).rejects.toThrow('infisical_connector_conflict')
    await store.setInfisicalAuth({ projectId: project.id, selection: null }, () => undefined)
    expect(await store.getInfisicalAuth(project.id, undefined)).toEqual({
      status: 'unconfigured',
      defaultMode: 'cli-session'
    })
  })

  it('accepts a CLI-derived profile beginning with st. without accepting service credentials', async () => {
    const store = new HostProjectSecretBindingStore(filePath)
    const scope = { infisicalProjectId: 'fixture', environment: 'dev', path: '/' }
    const project: Project = {
      id: 'synthetic',
      displayName: 'Synthetic',
      badgeColor: '',
      sourceRepoIds: [],
      createdAt: 1,
      updatedAt: 1,
      config: { secretConnectors: { infisical: { enabled: true, ...scope } } }
    }
    const profile = 'st.jones@example.com--acme'
    const request = {
      ...scope,
      projectId: project.id,
      selection: { mode: 'cli-session', profile }
    } as const
    await store.setInfisicalAuth(request, () => project)
    expect(() =>
      store.setInfisicalAuth(
        { ...request, selection: { mode: 'cli-session', profile: 'st.synthetic' } },
        () => project
      )
    ).toThrow('Invalid Infisical host authentication selection')
    expect(await store.getInfisicalAuth(project.id, project)).toEqual({
      status: 'configured',
      selection: { mode: 'cli-session', profile }
    })
  })

  it.each([
    ['git:[2001/db8::1]:team/repo', 'git:[2001:db8::1]/team/repo'],
    ['git:[ssh.github.com/443]:o/r', 'github:o/r']
  ])('resolves and deletes a binding saved under %s as %s', async (legacyId, projectId) => {
    const bindings = [hostEnv(legacyId, 'TOKEN', 'FROM_LEGACY')]
    await fs.writeFile(filePath, JSON.stringify({ version: 1, bindings, sealedBlobs: {} }))
    const store = new HostProjectSecretBindingStore(filePath)

    expect((await store.listSummaries(projectId)).map((entry) => entry.referenceDisplay)).toEqual([
      '$FROM_LEGACY'
    ])
    expect(await store.deleteBinding(projectId, 'TOKEN')).toBe(true)
    expect((await savedFile()).rows).toEqual([])
  })
})
