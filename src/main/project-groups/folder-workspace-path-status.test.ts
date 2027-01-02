import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import type { Repo } from '../../shared/repository/repo-types'
import { getFolderWorkspacePathStatus } from './folder-workspace-path-status'

let present: string
let missing: string

beforeAll(async () => {
  present = await mkdtemp(join(tmpdir(), 'orca-path-status-'))
  missing = join(present, 'missing')
})
afterAll(() => rm(present, { recursive: true, force: true }))

function repoAt(path: string, connectionId: string | null): Repo {
  return { id: path, path, displayName: 'docs', badgeColor: '', addedAt: 0, connectionId }
}

function readStatus(path: string, repos: Repo[], connectionId?: string) {
  return getFolderWorkspacePathStatus(
    { getRepos: () => repos },
    { scope: 'path', path, connectionId }
  )
}

it('reports a missing folder that an SSH project shares a path with', async () => {
  await expect(readStatus(missing, [repoAt(missing, 'ssh-1')])).resolves.toEqual({
    path: missing,
    exists: false,
    reason: 'missing'
  })
})

it('reports a missing folder above both an SSH and a local project', async () => {
  const repos = [repoAt(join(missing, 'a'), 'ssh-1'), repoAt(join(missing, 'b'), null)]
  await expect(readStatus(missing, repos)).resolves.toEqual({
    path: missing,
    exists: false,
    reason: 'missing'
  })
})

it('finds an existing folder above an SSH project', async () => {
  await expect(readStatus(present, [repoAt(join(present, 'app'), 'ssh-1')])).resolves.toEqual({
    path: present,
    exists: true
  })
})

it('does not answer from this disk when the request names an SSH connection', async () => {
  await expect(readStatus(present, [], 'ssh-1')).resolves.toEqual({
    path: present,
    exists: false,
    reason: 'unavailable'
  })
})
