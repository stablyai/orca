// Perf contract: one worktree metadata write (terminal-use or sort stamps, unread flags) saved all three
// metadata domains whole, so on a profile with about 4,000 worktrees every save re-serialized every row
// on main and re-parsed, re-split and re-hashed it in the profile writer (perf/worktree-metadata-row-patches).

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { WORKTREE_METADATA_DOMAINS } from '../../profile-save-domains'
import { fixture } from './profile-state-delayed-authority-fixture'

const LOCAL = 'repo-local::/fixture/local'
const METADATA: readonly string[] = WORKTREE_METADATA_DOMAINS

let appDir = ''
afterEach(() => {
  vi.useRealTimers()
  rmSync(appDir, { recursive: true, force: true })
})

it('saves one changed metadata row as one row, and the whole domains only after a failed write', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  appDir = mkdtempSync(join(tmpdir(), 'orca-meta-row-patches-perf-'))
  installFakeAppEnvironment({ getPath: () => appDir })
  const { store, authority } = await fixture()
  const local = hostWorktreeTarget({ id: LOCAL, hostId: 'local' })
  const twin = hostWorktreeTarget({ id: LOCAL, hostId: 'ssh:twin-host' })
  store.setWorktreeMeta(local, { comment: 'naïve 修复 ✓' })
  store.setWorktreeMeta(twin, { instanceId: 'instance-twin', comment: 'twin' })
  store.setWorktreeMeta(
    hostWorktreeTarget({ id: 'repo-local::/fixture/second', hostId: 'local' }),
    { instanceId: 'instance-second', displayName: 'Second' }
  )
  await store.flushPendingOrThrowAsync()

  // The metadata domains a save sent whole, and the rows it sent as patches.
  const saved = async () => {
    authority.captures.length = 0
    authority.patchCaptures.length = 0
    await store.flushPendingOrThrowAsync()
    return {
      whole: authority.captures
        .flat()
        .map(({ domain }) => domain)
        .filter((domain) => METADATA.includes(domain))
        .sort(),
      rows: authority.patchCaptures
        .flat()
        .flatMap(({ domain, operations }) =>
          operations.map((operation) => `${domain} ${operation.kind} ${operation.path.join('/')}`)
        )
    }
  }

  store.setWorktreeMeta(local, { comment: 'naïve 修复 ✓✓' })
  expect(await saved()).toEqual({ whole: [], rows: [`worktreeMeta set ${LOCAL}`] })
  store.setWorktreeMeta(twin, { comment: 'twin, edited' })
  expect(await saved()).toEqual({
    whole: [],
    rows: ['worktreeMetaByIdentity set wt2:ssh%3Atwin-host:instance-twin']
  })

  authority.failNextWrite()
  store.setWorktreeMeta(local, { comment: 'after failure' })
  await expect(store.flushPendingOrThrowAsync()).rejects.toThrow('profile_state_write_failed')
  expect(await saved()).toEqual({
    whole: ['worktreeIdentityAliases', 'worktreeMeta', 'worktreeMetaByIdentity'],
    rows: []
  })

  store.setWorktreeMeta(local, { comment: 'patched again' })
  expect(await saved()).toEqual({ whole: [], rows: [`worktreeMeta set ${LOCAL}`] })
})
