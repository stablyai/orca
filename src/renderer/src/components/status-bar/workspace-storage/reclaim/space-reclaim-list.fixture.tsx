import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { SpaceReclaimCandidate } from '../../../../../../shared/workspace-disk-space/space-reclaim-types'
import { SpaceReclaimDiskLine } from './space-reclaim-host-header'
import { SpaceReclaimList } from './space-reclaim-list'

// Made-up projects and folders on a made-up nearly full disk.
const GiB = 1024 * 1024 * 1024
const MiB = 1024 * 1024

const CANDIDATES: SpaceReclaimCandidate[] = [
  {
    id: 'worktree:/work/acme/web/blue-heron',
    group: 'idle-worktree',
    reason: 'clean-pushed-idle',
    action: 'remove-worktree',
    path: '/work/acme/web/blue-heron',
    displayName: 'blue-heron',
    sizeBytes: 3.4 * GiB,
    idleDays: 12,
    worktreeId: 'repo-web::/work/acme/web/blue-heron',
    repoDisplayName: 'web',
    branch: 'fix/login-redirect'
  },
  {
    id: 'worktree:/work/acme/api/quiet-lake',
    group: 'idle-worktree',
    reason: 'clean-pushed-idle',
    action: 'remove-worktree',
    path: '/work/acme/api/quiet-lake',
    displayName: 'quiet-lake',
    sizeBytes: 1.9 * GiB,
    idleDays: 9,
    worktreeId: 'repo-api::/work/acme/api/quiet-lake',
    repoDisplayName: 'api',
    branch: 'feat/rate-limits'
  },
  {
    id: 'cache:updater',
    group: 'orca-cache',
    reason: 'update-cache',
    action: 'clear-cache',
    path: '/home/demo/.cache/demo-updater',
    displayName: 'Orca update downloads',
    sizeBytes: 540 * MiB,
    idleDays: null
  },
  {
    id: 'worktree:/work/acme/web/scratch-1',
    group: 'unmanaged-worktree',
    reason: 'not-managed-clean-pushed',
    action: 'remove-unmanaged',
    path: '/work/acme/web/scratch-1',
    displayName: 'scratch-1',
    sizeBytes: 2.2 * GiB,
    idleDays: 40,
    repoDisplayName: 'web',
    branch: 'spike/cache'
  },
  {
    id: 'folder:/work/acme/old-docs',
    group: 'stray-folder',
    reason: 'broken-worktree',
    action: 'remove-unmanaged',
    path: '/work/acme/old-docs',
    displayName: 'old-docs',
    sizeBytes: 780 * MiB,
    idleDays: 64
  },
  {
    id: 'worktree:/work/acme/api/busy-otter',
    group: 'kept-work',
    reason: 'uncommitted',
    action: null,
    path: '/work/acme/api/busy-otter',
    displayName: 'busy-otter',
    sizeBytes: 2.8 * GiB,
    idleDays: 21,
    worktreeId: 'repo-api::/work/acme/api/busy-otter',
    repoDisplayName: 'api',
    branch: 'feat/billing'
  },
  {
    id: 'big:/home/demo/.cache/build',
    group: 'big-folder',
    reason: 'big-cache',
    action: null,
    path: '/home/demo/.cache/build',
    displayName: '/home/demo/.cache/build',
    sizeBytes: 16 * GiB,
    idleDays: null
  }
]

export const lowDisk = defineFixture({
  width: 640,
  render: () => (
    <div className="flex flex-col gap-3 p-4">
      <SpaceReclaimDiskLine disk={{ path: '/work', freeBytes: 0.8 * GiB, totalBytes: 435 * GiB }} />
      <SpaceReclaimList candidates={CANDIDATES} busyIds={new Set()} onAction={() => undefined} />
    </div>
  )
})

export const empty = defineFixture({
  width: 640,
  render: () => (
    <div className="flex flex-col gap-3 p-4">
      <SpaceReclaimDiskLine disk={{ path: '/work', freeBytes: 210 * GiB, totalBytes: 435 * GiB }} />
      <SpaceReclaimList candidates={[]} busyIds={new Set()} onAction={() => undefined} />
    </div>
  )
})
