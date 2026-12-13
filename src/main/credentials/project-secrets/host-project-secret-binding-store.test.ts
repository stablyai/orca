import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HostProjectSecretBindingStore } from './host-project-secret-binding-store'

const SSH_ID = 'git:ssh.bitbucket.org/ws/repo'
const ID = 'git:bitbucket.org/ws/repo'

function hostEnv(projectId: string, name: string, envVarName: string) {
  return { projectId, hostId: 'local', name, value: { kind: 'host-env', envVarName }, updatedAt: 1 }
}

type SavedBinding = { projectId: string; name: string; value: { envVarName?: string } }

describe('HostProjectSecretBindingStore Bitbucket SSH re-key', () => {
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
})

describe('HostProjectSecretBindingStore Project ID succession', () => {
  let dir: string

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true })
  })

  it('moves bindings to the renamed Project without overwriting one saved there', async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-secret-bindings-'))
    const filePath = path.join(dir, 'project-secret-bindings.json')
    const bindings = [
      hostEnv('repo:r1', 'ONLY_OLD', 'MOVED'),
      hostEnv('repo:r1', 'BOTH', 'OLD'),
      hostEnv('github:acme/api', 'BOTH', 'KEPT')
    ]
    await fs.writeFile(filePath, JSON.stringify({ version: 1, bindings, sealedBlobs: {} }))
    const store = new HostProjectSecretBindingStore(filePath)

    void store.followRenamedProjects(new Map([['repo:r1', 'github:acme/api']]))

    const summaries = await store.listSummaries('github:acme/api')
    expect(summaries.map((entry) => [entry.name, entry.referenceDisplay])).toEqual([
      ['ONLY_OLD', '$MOVED'],
      ['BOTH', '$KEPT']
    ])
    expect((await store.listSummaries('repo:r1')).map((entry) => entry.name)).toEqual(['BOTH'])

    // The kept collision must not rewrite the file on every later pass (each launch).
    const compact = JSON.stringify(JSON.parse(await fs.readFile(filePath, 'utf8')))
    await fs.writeFile(filePath, compact)
    await store.followRenamedProjects(new Map([['repo:r1', 'github:acme/api']]))
    expect(await fs.readFile(filePath, 'utf8')).toBe(compact)
  })
})
