import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import type { WorkspaceHookOwner } from '../../shared/workspace-setup/hooks/workspace-hook-owner'
import { parseOrcaYaml } from '../../shared/workspace-setup/orca-yaml'
import {
  ArchiveHookChangedError,
  archiveTrustHash,
  loadArchiveHooksForRemoval
} from './archive-hook-trust-content'

let dir = ''

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'orca-archive-pin-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

it('enforces the archive pin check for a local repo even when a stale connectionId is present', async () => {
  const approvedYaml = 'scripts:\n  archive: echo approved\n'
  const modifiedYaml = 'scripts:\n  archive: echo tampered\n'
  await writeFile(join(dir, 'orca.yaml'), modifiedYaml)

  const owner: WorkspaceHookOwner = {
    id: 'repo-stale-conn',
    path: dir,
    displayName: 'repo-stale-conn',
    kind: 'git',
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    connectionId: 'stale-ssh-target'
  }
  const staleApprovedHash = archiveTrustHash(owner, parseOrcaYaml(approvedYaml))
  const currentHash = archiveTrustHash(owner, parseOrcaYaml(modifiedYaml))

  await expect(
    loadArchiveHooksForRemoval(owner, { runHooks: true, approvedArchiveHash: staleApprovedHash })
  ).rejects.toBeInstanceOf(ArchiveHookChangedError)

  const loaded = await loadArchiveHooksForRemoval(owner, {
    runHooks: true,
    approvedArchiveHash: currentHash
  })
  expect(loaded.hooks?.scripts.archive).toBe('echo tampered')
})
