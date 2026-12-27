// `references list/find --worktree` must answer any spelling of the checkout it names.
import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { ReferenceWorkspace } from '#shared/workspace-attachments/runtime-reference-contracts'
import { selectReferenceWorkspace } from './runtime-reference-catalog'

// realpath the temp root so reference rows carry the physical spelling git would report.
let directory: string
let checkout: string
let alias: string

beforeEach(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), 'orca-reference-selector-')))
  checkout = join(directory, 'checkout')
  await mkdir(checkout)
  alias = join(directory, 'alias')
  await symlink(checkout, alias)
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

function referenceRow(path: string, hostId?: ExecutionHostId): ReferenceWorkspace {
  return {
    id: `repo::${path}`,
    repoId: 'repo',
    displayName: path,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    linkedLinearIssueWorkspaceId: null,
    linkedLinearIssueOrganizationUrlKey: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    path,
    head: '',
    branch: 'main',
    isBare: false,
    isMainWorktree: true,
    kind: 'worktree',
    name: path,
    repo: 'repo',
    ...(hostId ? { hostId } : {})
  }
}

describe('a path: selector over reference workspaces', () => {
  it('still resolves the exact physical spelling it always did', async () => {
    const row = referenceRow(checkout, 'local')
    await expect(selectReferenceWorkspace([row], `path:${checkout}`)).resolves.toBe(row)
  })

  it('resolves a symlink alias for a local row registered by its physical spelling', async () => {
    const row = referenceRow(checkout, 'local')
    const lookup = selectReferenceWorkspace([row], `path:${alias}`)
    await expect(lookup).resolves.toBe(row)
    await expect(selectReferenceWorkspace([row], alias)).resolves.toBe(row)
  })

  it('resolves a physical path for a local row registered by an alias spelling', async () => {
    const row = referenceRow(alias, 'local')
    await expect(selectReferenceWorkspace([row], `path:${checkout}`)).resolves.toBe(row)
  })

  it('leaves a row on another host comparing as written', async () => {
    const row = referenceRow(checkout, 'ssh:build-server')
    await expect(selectReferenceWorkspace([row], `path:${alias}`)).rejects.toThrow(
      'selector_not_found'
    )
  })

  it('does not fold the darwin /tmp alias onto a row another host owns', async () => {
    const row = referenceRow('/private/tmp/orca-remote-fold', 'ssh:build-server')
    await expect(selectReferenceWorkspace([row], 'path:/tmp/orca-remote-fold')).rejects.toThrow(
      'selector_not_found'
    )
  })
})
