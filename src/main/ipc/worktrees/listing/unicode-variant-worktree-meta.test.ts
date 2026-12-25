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
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { adoptUnicodeVariantWorktreeMeta } from '../../../workspaces/catalog/unicode-variant-worktree-meta'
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
    written.setWorkspaceSession(sessionWithTabIn(nfdId))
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

  it('keeps saved branch-retention policy when removal names a Unicode alias before listing', async () => {
    const { store, repo } = setup()
    const saved = store.setWorktreeMeta(local(nfdId), { preserveBranchOnDelete: true })
    class RemovalRuntime extends OrcaRuntimeService {
      constructor(owner: Store) {
        super(owner)
        vi.spyOn(this.worktreeCatalog, 'listRepo').mockResolvedValue({
          ok: true,
          worktrees: gitRows
        })
      }
    }
    const target = await new RemovalRuntime(store).resolveWorktreeRemovalTarget(`id:${nfdId}`)
    expect(target).toMatchObject({ id: nfcId, instanceId: saved.instanceId })
    expect(store.getWorktreeMetaForHost(nfcId, 'local')?.preserveBranchOnDelete).toBe(true)
    expect(store.getWorktreeMetaForHost(nfdId, 'local')).toBeUndefined()

    // Repeated explicit resolution of an already-checked Unicode target or newly churned targets must not re-scan fleet metadata.
    const metaScans = vi.spyOn(store, 'getAllWorktreeMeta')
    try {
      await new RemovalRuntime(store).resolveWorktreeRemovalTarget(`id:${nfcId}`)
      const churnRows = Array.from({ length: 750 }, (_, index) => ({
        path: `/repo/café-${index}`,
        head: 'a'.repeat(40),
        branch: `refs/heads/café-${index}`,
        isBare: false,
        isMainWorktree: false
      }))
      class ChurnRuntime extends OrcaRuntimeService {
        constructor(owner: Store) {
          super(owner)
          vi.spyOn(this.worktreeCatalog, 'listRepo').mockResolvedValue({
            ok: true,
            worktrees: churnRows
          })
        }
      }
      const churnRuntime = new ChurnRuntime(store)
      for (const row of churnRows) {
        await churnRuntime.resolveWorktreeRemovalTarget(`id:${repo.id}::${row.path}`)
      }
      expect(metaScans).not.toHaveBeenCalled()
    } finally {
      metaScans.mockRestore()
    }
  })

  it('still adopts a later-restored Unicode checkout after an earlier full listing marked the repo checked', async () => {
    const { store, repo } = setup()
    const saved = store.setWorktreeMeta(local(nfdId), { preserveBranchOnDelete: true })
    // Full listing runs while the non-ASCII checkout is absent (only ASCII main worktree listed).
    expect(adoptUnicodeVariantWorktreeMeta(store, repo, [{ path: repo.path }])).toBe(false)
    class RestoredRuntime extends OrcaRuntimeService {
      constructor(owner: Store) {
        super(owner)
        vi.spyOn(this.worktreeCatalog, 'listRepo').mockResolvedValue({
          ok: true,
          worktrees: gitRows
        })
      }
    }
    const target = await new RestoredRuntime(store).resolveWorktreeRemovalTarget(`id:${nfcId}`)
    expect(target).toMatchObject({ id: nfcId, instanceId: saved.instanceId })
    expect(store.getWorktreeMetaForHost(nfcId, 'local')?.preserveBranchOnDelete).toBe(true)
    expect(store.getWorktreeMetaForHost(nfdId, 'local')).toBeUndefined()
  })

  it.each<[string, (store: Store) => void]>([
    ['metadata', (store) => store.setWorktreeMeta(local(nfcId), { displayName: 'Current task' })],
    ['a saved session', (store) => store.setWorkspaceSession(sessionWithTabIn(nfcId))],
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
    store.setWorkspaceSession(sessionWithTabIn(nfdId))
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

  // Session partitions are rewritten across hosts while locator aliases stay host-scoped, so an
  // adoption that touched a remote partition would strand that host's session under a moved id.
  it('leaves everything in place when a remote host saved a session under the stale id', () => {
    const { store, repo } = setup()
    store.setWorkspaceSession(sessionWithTabIn(nfdId), 'ssh:box')
    const before = store.getWorkspaceSession('ssh:box')

    buildDetectedGitWorktrees(store, repo, gitRows)

    expect(store.getWorktreeMetaForHost(nfdId, 'local')?.displayName).toBe('Old task')
    expect(store.getWorktreeMetaForHost(nfcId, 'local')).toBeUndefined()
    expect(Object.keys(store.getWorkspaceSession('ssh:box').tabsByWorktree)).toEqual([nfdId])
    expect(store.getWorkspaceSession('ssh:box')).toEqual(before)
  })

  it('shares one bounded batch across every repo listed in a turn and finishes past a refusal', async () => {
    let now = 0
    // Every clock read spends the whole budget, so each turn attempts exactly one move.
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 10))
    const store = createStore()
    const fleet = ['repo-1', 'repo-2'].map((repoId) => {
      const repo = makeRepo({
        id: repoId,
        path: `/v/${repoId}`,
        externalWorktreeVisibility: 'hide'
      })
      store.addRepo(repo)
      const tasks = [0, 1, 2].map((i) => ({
        nfd: `${repoId}::/v/${NFD}/${repoId}-${i}`,
        nfc: `${repoId}::/v/${NFC}/${repoId}-${i}`,
        row: { ...gitRows[1], path: `/v/${NFC}/${repoId}-${i}` }
      }))
      tasks.forEach(({ nfd }, i) => store.setWorktreeMeta(local(nfd), { displayName: `Old ${i}` }))
      return {
        repo,
        tasks,
        rows: [{ ...gitRows[0], path: `/v/${repoId}` }, ...tasks.map((t) => t.row)]
      }
    })
    const [first, second] = fleet
    store.setWorktreeMeta(local(first.tasks[1].nfc), { displayName: 'Current task' })
    const pending = () =>
      fleet
        .flatMap(({ tasks }) => tasks)
        .filter(({ nfd }) => store.getWorktreeMetaForHost(nfd, 'local')).length
    // The runtime scan join lists every repo in one synchronous turn.
    const listFleet = () =>
      fleet.forEach(({ repo, rows }) => buildDetectedGitWorktrees(store, repo, rows))
    const nextTurn = () => new Promise((resolve) => setImmediate(resolve))

    listFleet()
    expect(pending()).toBe(5)
    // Three turns finish the first repo (one of them a refusal), three more the second.
    for (let turn = 1; turn < 6; turn += 1) {
      await nextTurn()
      listFleet()
    }

    expect(pending()).toBe(1)
    expect(store.getWorktreeMetaForHost(first.tasks[0].nfc, 'local')?.displayName).toBe('Old 0')
    expect(store.getWorktreeMetaForHost(first.tasks[1].nfc, 'local')?.displayName).toBe(
      'Current task'
    )
    expect(store.getWorktreeMetaForHost(first.tasks[1].nfd, 'local')?.displayName).toBe('Old 1')
    expect(store.getWorktreeMetaForHost(first.tasks[2].nfc, 'local')?.displayName).toBe('Old 2')
    second.tasks.forEach(({ nfc }, i) =>
      expect(store.getWorktreeMetaForHost(nfc, 'local')?.displayName).toBe(`Old ${i}`)
    )
  })

  it('migrates nothing off macOS, where the two spellings are different folders', () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
    const { store, repo } = setup()

    const task = buildDetectedGitWorktrees(store, repo, gitRows).find((row) => row.id === nfcId)

    expect(task?.visible).toBe(false)
    expect(store.getWorktreeMetaForHost(nfdId, 'local')?.displayName).toBe('Old task')
  })
})
