import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import {
  createStore,
  makeRepo,
  testState,
  closeTestStores
} from '../../../../../persistence/persistence-test-harness'
import type { Store } from '../../../../../persistence/loading-store/store'
import { hostWorktreeTarget } from '../../../../../../shared/worktree/host-qualified-identity'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../../../../shared/workspace/identity/workspace-scope'

const SSH = 'ssh:box'
const UNKNOWN = { version: 1, state: 'partial', outside: [] }
const WARNED = {
  version: 1,
  state: 'complete',
  outside: [{ forgeHost: 'github.com', owner: 'org', repo: 'q', number: 17 }]
}
const identity = (id: string) => ({
  canonicalKey: `github.com/org/${id}`,
  remoteName: 'origin',
  remoteUrl: `https://github.com/org/${id}`
})

// Q is registered twice under one ID: locally (L) and on SSH host `box` (S). Removing only S prunes
// S's child C, whose only parent evidence is a folder link. C's marker must name the host C was
// proven to live on before its metadata went (S), not the sibling registration that is left (L).
describe('removing one host registration of a same-ID project marks the pruned child on its own host', () => {
  const harness = createOrchestrationRpcHarness()
  let store: Store
  let localPrimary: string, sshPrimary: string, child: string, qPath: string
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-pr-scoped-removal-'))
    store = createStore()
    const pPath = join(testState.dir, 'p')
    qPath = join(testState.dir, 'q')
    mkdirSync(pPath, { recursive: true })
    mkdirSync(qPath, { recursive: true })
    store.addRepo(makeRepo({ id: 'p', path: pPath, gitRemoteIdentity: identity('p') }))
    store.addRepo(makeRepo({ id: 'q', path: qPath, gitRemoteIdentity: identity('q') }))
    addSshRepos(store)
    localPrimary = `p::${pPath}`
    sshPrimary = 's::/remote/s'
    child = 'q::/remote/q/child'
    store.setWorktreeMeta(hostWorktreeTarget({ id: localPrimary, hostId: 'local' }), {
      instanceId: 'local-primary',
      createdAt: 1
    })
    store.setWorktreeMeta(hostWorktreeTarget({ id: sshPrimary, hostId: SSH }), {
      instanceId: 'ssh-primary',
      createdAt: 1
    })
    store.setWorktreeMeta(hostWorktreeTarget({ id: child, hostId: SSH }), {
      instanceId: 'child-instance',
      createdAt: 1
    })
    // C's only parent evidence: a cross-store link to a folder, saved by C's own (SSH) bucket.
    expect(
      store.setCrossStoreWorkspaceLineage(
        {
          childWorkspaceKey: worktreeWorkspaceKey(child),
          childInstanceId: 'child-instance',
          parent: {
            installationId: 'other-store',
            workspaceKey: folderWorkspaceKey('remote-folder'),
            instanceId: 'remote-folder'
          },
          origin: 'cli',
          capture: { source: 'explicit-cli-flag', confidence: 'explicit' },
          createdAt: 1
        },
        SSH
      )
    ).toBeDefined()
  })
  afterEach(async () => {
    harness.cleanup()
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  /** S (Q on box) and the SSH primary's own project, which only box has. */
  function addSshRepos(target: Store, which: 'all' | 'q' = 'all') {
    target.addRepo(
      makeRepo({
        id: 'q',
        path: '/remote/q',
        connectionId: 'box',
        gitRemoteIdentity: identity('q')
      })
    )
    if (which === 'all') {
      target.addRepo(
        makeRepo({
          id: 's',
          path: '/remote/s',
          connectionId: 'box',
          gitRemoteIdentity: identity('s')
        })
      )
    }
  }

  /** A fresh worker on `primary` reports Q#17 through an accepted worker_done. */
  const report = async (current: Store, primary: string, hostScope: string | null) => {
    harness.cleanup()
    const { db, ctx } = harness.setup(true, current)
    const task = db.createTask({ spec: 'Make the change' })
    const { dispatch } = db.createStartingWorkerDispatch({
      taskId: task.id,
      startOptions: {},
      creator: { kind: 'system' },
      maxDepth: 1
    })
    db.recordWorkerStage({
      dispatchId: dispatch.id,
      stage: 'input',
      worktreeId: primary,
      terminalHandle: 'term_worker'
    })
    db.db
      .prepare('UPDATE dispatch_contexts SET assignee_handle = ?, host_scope = ? WHERE id = ?')
      .run('term_worker', hostScope, dispatch.id)
    db.markWorkerDispatchReady(dispatch.id)
    const receipt = await harness.call(
      'orchestration.send',
      {
        from: 'term_worker',
        type: 'worker_done',
        subject: 'Opened org/q#17',
        payload: JSON.stringify({ taskId: task.id, dispatchId: dispatch.id, outcome: 'succeeded' })
      },
      ctx
    )
    expect(receipt).toMatchObject({ lifecycle: { action: 'completed' } })
    return JSON.parse(db.getTask(task.id)!.result!).workspaceCheck
  }
  const sshReport = (current: Store) =>
    report(current, sshPrimary, JSON.stringify({ kind: 'ssh', targetId: 'box' }))
  const localReport = (current: Store) =>
    report(current, localPrimary, JSON.stringify({ kind: 'local', hostId: 'local' }))

  const sshMarker = () => ({ [JSON.stringify([SSH, worktreeWorkspaceKey(child)])]: true })

  it('stamps the SSH host, keeps it through a SQLite reload, and stays unknown when S returns', async () => {
    // Before removal the link itself keeps both unknown: a cross-store row names a workspace key,
    // not a host, so even the local check cannot rule it out.
    expect(await sshReport(store)).toEqual(UNKNOWN)
    expect(await localReport(store)).toEqual(UNKNOWN)

    // The desktop's removal of the exact SSH row, through the runtime (what repo.rm also reaches).
    harness.cleanup()
    const { runtime } = harness.setup(true, store)
    const sshRow = store.getRepos().find((repo) => repo.id === 'q' && repo.connectionId === 'box')
    await runtime.removeProject(sshRow!)
    expect(store.getRepos().filter((repo) => repo.id === 'q')).toHaveLength(1)
    expect(store.getAllCrossStoreWorkspaceLineage()).toEqual({})
    expect(store.getWorkspaceLineageUncertainty()).toEqual(sshMarker())

    await store.flushPendingOrThrowAsync()
    const reopened = createStore()
    expect(reopened.getWorkspaceLineageUncertainty()).toEqual(sshMarker())
    // The surviving local sibling inherits no uncertainty: a local report still warns.
    expect(await localReport(reopened)).toEqual(WARNED)

    // The same SSH registration comes back. A fresh SSH report must not read Q#17 as outside:
    // C's folder evidence is gone and only its marker says so.
    addSshRepos(reopened, 'q')
    expect(await sshReport(reopened)).toEqual(UNKNOWN)
    expect(await localReport(reopened)).toEqual(WARNED)
  })
})
