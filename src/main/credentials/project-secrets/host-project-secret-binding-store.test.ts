import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ProjectSecretBindingSet } from '#shared/rpc-contract/projects/project-runtime-params'
import { HostProjectSecretBindingStore } from './host-project-secret-binding-store'

const SSH_ID = 'git:ssh.bitbucket.org/ws/repo'
const ID = 'git:bitbucket.org/ws/repo'

function hostEnv(projectId: string, name: string, envVarName: string) {
  return { projectId, hostId: 'local', name, value: { kind: 'host-env', envVarName }, updatedAt: 1 }
}

type SavedBinding = { projectId: string; name: string; value: { envVarName?: string } }

describe('HostProjectSecretBindingStore legacy remote re-key', () => {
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
