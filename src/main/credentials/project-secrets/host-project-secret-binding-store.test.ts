import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

  it('refuses a write after a failed read, keeping every saved binding', async () => {
    const store = new HostProjectSecretBindingStore(filePath)
    const before = await fs.readFile(filePath, 'utf8')
    const busy = Object.assign(new Error('busy'), { code: 'EBUSY' })
    const save = () =>
      store.setBinding({ projectId: ID, name: 'NEW', kind: 'host-env', envVarName: 'NEW' })

    vi.spyOn(fs, 'readFile').mockRejectedValueOnce(busy)
    await expect(save()).rejects.toThrow('no secrets were changed')
    expect(await fs.readFile(filePath, 'utf8')).toBe(before)

    await save()
    expect((await savedFile()).rows).toHaveLength(4)
  })

  it('deletes the ssh.bitbucket.org binding a deleted one shadowed, so it cannot come back', async () => {
    const store = new HostProjectSecretBindingStore(filePath)

    expect(await store.deleteBinding(ID, 'BOTH')).toBe(true)

    expect(await savedFile()).toEqual({ rows: [[ID, 'ONLY_SSH', 'FROM_SSH']], sealedBlobs: {} })
    expect((await store.listSummaries(ID)).map((entry) => entry.name)).toEqual(['ONLY_SSH'])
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

describe('HostProjectSecretBindingStore unreadable file', () => {
  it.each([
    ['truncated mid-write', '{"version":1,"bindings":['],
    ['sealed blobs not an object', '{"version":1,"bindings":[],"sealedBlobs":[]}']
  ])('refuses a write rather than replace a file it cannot read (%s)', async (_, corrupt) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-secret-bindings-'))
    const filePath = path.join(dir, 'project-secret-bindings.json')
    await fs.writeFile(filePath, corrupt)
    try {
      const store = new HostProjectSecretBindingStore(filePath)
      await expect(
        store.setBinding({ projectId: ID, name: 'NEW', kind: 'host-env', envVarName: 'NEW' })
      ).rejects.toThrow()
      expect(await fs.readFile(filePath, 'utf8')).toBe(corrupt)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
})
