import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { worktreeWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../../persistence/persistence-test-harness'
import type { Store } from '../../../persistence/loading-store/store'
import { terminalTab } from '../../../persistence/__fixtures__/wsl-mover/wsl-mover-profile-rows'
import { buildDetectedGitWorktrees } from './ssh-worktree-fallback'

// #51798: metadata keyed by the NFD spelling must be found when git lists the NFC spelling.
// Escapes keep the two Unicode spellings of the same visible name distinct in source.
const NFD = 'ア\u30d5\u309aリ'
const NFC = 'ア\u30d7リ'
const nfdId = `repo-1::/v/${NFD}/task`
const nfcId = `repo-1::/v/${NFC}/task`
const local = (id: string) => hostWorktreeTarget({ id, hostId: 'local' })
const gitRows = [
  { path: '/v/repo', head: 'a', branch: 'refs/heads/main', isBare: false, isMainWorktree: true },
  {
    path: `/v/${NFC}/task`,
    head: 'b',
    branch: 'refs/heads/task',
    isBare: false,
    isMainWorktree: false
  }
]

function sessionWithTabIn(worktreeId: string) {
  return {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: { [worktreeId]: [terminalTab(`tab-${worktreeId}`, worktreeId, null, null)] }
  }
}

describe('worktree metadata saved under another Unicode spelling of a listed path', () => {
  const realPlatform = process.platform
  beforeEach(() => {
    // Unicode spellings are one folder only on macOS.
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-unicode-meta-'))
  })
  afterEach(async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: realPlatform })
    vi.restoreAllMocks()
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  const setup = () => {
    const store = createStore()
    const repo = makeRepo({ id: 'repo-1', path: '/v/repo', externalWorktreeVisibility: 'hide' })
    store.addRepo(repo)
    store.setWorktreeMeta(local(nfdId), { displayName: 'Old task', orcaCreatedAt: 1, sortOrder: 7 })
    return { store, repo }
  }

  // Saved state survives a restart: both rows come from a profile an older version wrote.
  const reload = async (store: Store): Promise<Store> => {
    await store.flushPendingOrThrowAsync()
    await closeTestStores()
    return createStore()
  }

  it('re-keys saved NFD metadata and sessions over the scan stamp at the listed NFC path', async () => {
    const { store: written, repo } = setup()
    written.parts.sessionSnapshots.setWorkspaceSession(sessionWithTabIn(nfdId))
    // What the runtime scan join writes for a listed checkout without metadata.
    written.setWorktreeMeta(local(nfcId), {})
    const store = await reload(written)

    const task = buildDetectedGitWorktrees(store, repo, gitRows).find((row) => row.id === nfcId)

    expect(task?.visible).toBe(true)
    expect(task?.displayName).toBe('Old task')
    const reloaded = await reload(store)
    expect(reloaded.getWorktreeMetaForHost(nfcId, 'local')).toMatchObject({
      displayName: 'Old task',
      sortOrder: 7
    })
    expect(reloaded.getWorktreeMetaForHost(nfdId, 'local')).toBeUndefined()
    expect(Object.keys(reloaded.getWorkspaceSession().tabsByWorktree)).toEqual([nfcId])
  })

  it.each<[string, (store: Store) => void]>([
    ['metadata', (store) => store.setWorktreeMeta(local(nfcId), { displayName: 'Current task' })],
    [
      'a saved session',
      (store) => store.parts.sessionSnapshots.setWorkspaceSession(sessionWithTabIn(nfcId))
    ],
    [
      'a workspace-only parent link',
      (store) =>
        store.setWorkspaceLineage({
          childWorkspaceKey: worktreeWorkspaceKey(nfcId),
          parentWorkspaceKey: worktreeWorkspaceKey('repo-1::/v/repo'),
          origin: 'manual',
          capture: { source: 'explicit-cli-flag', confidence: 'explicit' },
          createdAt: 1
        })
    ],
    [
      'a child linked to it as parent',
      (store) =>
        store.setWorktreeLineage(local('repo-1::/v/repo/child'), {
          worktreeId: 'repo-1::/v/repo/child',
          worktreeInstanceId: 'child-instance',
          parentWorktreeId: nfcId,
          parentWorktreeInstanceId: 'nfc-instance',
          origin: 'manual',
          capture: { source: 'explicit-cli-flag', confidence: 'explicit' },
          createdAt: 1
        })
    ]
  ])('leaves both spellings untouched when the NFC id already holds %s', (_, seed) => {
    const { store, repo } = setup()
    store.parts.sessionSnapshots.setWorkspaceSession(sessionWithTabIn(nfdId))
    seed(store)
    const before = {
      nfc: store.getWorktreeMetaForHost(nfcId, 'local'),
      session: store.getWorkspaceSession(),
      lineage: store.getAllWorkspaceLineage()
    }

    buildDetectedGitWorktrees(store, repo, gitRows)

    expect(store.getWorktreeMetaForHost(nfdId, 'local')?.displayName).toBe('Old task')
    expect(store.getWorktreeMetaForHost(nfcId, 'local')).toEqual(before.nfc)
    expect(store.getWorkspaceSession()).toEqual(before.session)
    expect(store.getAllWorkspaceLineage()).toEqual(before.lineage)
  })

  it('leaves the NFD state in place when another host owns its raw bucket', () => {
    const store = createStore()
    const repo = makeRepo({ id: 'repo-1', path: '/v/repo', externalWorktreeVisibility: 'hide' })
    store.addRepo(repo)
    // The first host to write a locator owns its raw metadata, session and lineage buckets.
    store.setWorktreeMeta(hostWorktreeTarget({ id: nfdId, hostId: 'ssh:box' }), {})
    store.setWorktreeMeta(local(nfdId), { displayName: 'Old task', orcaCreatedAt: 1 })

    buildDetectedGitWorktrees(store, repo, gitRows)

    expect(store.getWorktreeMetaForHost(nfdId, 'local')?.displayName).toBe('Old task')
    expect(store.getWorktreeMetaForHost(nfcId, 'local')).toBeUndefined()
  })
})
