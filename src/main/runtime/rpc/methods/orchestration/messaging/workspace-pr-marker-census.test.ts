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
import type { PersistedState } from '../../../../../../shared/orca-profiles/persisted-state-types'
import { hostWorktreeTarget } from '../../../../../../shared/worktree/host-qualified-identity'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../../../../shared/workspace/identity/workspace-scope'
import {
  LINEAGE_SCAN_ROW_LIMIT,
  markLineageUncertainty
} from '../../../../../../shared/worktree/lineage/lineage-uncertainty'
import {
  lineageRecordSize,
  registerStateLineageRecords
} from '../../../../../../shared/worktree/lineage/lineage-record-census'

const WARNED = {
  version: 1,
  state: 'complete',
  outside: [{ forgeHost: 'github.com', owner: 'org', repo: 'q', number: 17 }]
}
const UNKNOWN = { version: 1, state: 'partial', outside: [] }
const capture = { source: 'explicit-cli-flag', confidence: 'explicit' } as const
const RECORDS = [
  'worktreeLineageById',
  'workspaceLineageByChildKey',
  'crossStoreLineageByChildKey',
  'workspaceLineageUncertaintyByChild'
] as const

type StoreState = { state: PersistedState }
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Store keeps its persisted state in `state`; the test reads and instruments the records it holds.
const stateOf = (store: Store) => (store as unknown as StoreState).state

/** Replaces each lineage record the Store holds with a Proxy over the same keys that counts native
 *  key preparation (for…in and Object.keys both call `ownKeys`), and lets the Store count it the
 *  way it does when it loads a state. Only enumeration from then on is counted. */
function instrument(store: Store) {
  const state = stateOf(store)
  const enumerations: Record<string, number> = Object.fromEntries(RECORDS.map((f) => [f, 0]))
  let counting = false
  /** The same record behind a Proxy that counts native key preparation for `field`. */
  const counted = <T extends object>(field: (typeof RECORDS)[number], record: T): T =>
    new Proxy(record, {
      ownKeys(target) {
        if (counting) {
          enumerations[field]!++
        }
        return Reflect.ownKeys(target)
      }
    })
  state.worktreeLineageById = counted('worktreeLineageById', state.worktreeLineageById)
  state.workspaceLineageByChildKey = counted(
    'workspaceLineageByChildKey',
    state.workspaceLineageByChildKey
  )
  state.crossStoreLineageByChildKey = counted<
    NonNullable<PersistedState['crossStoreLineageByChildKey']>
  >('crossStoreLineageByChildKey', state.crossStoreLineageByChildKey ?? {})
  state.workspaceLineageUncertaintyByChild = counted<
    NonNullable<PersistedState['workspaceLineageUncertaintyByChild']>
  >('workspaceLineageUncertaintyByChild', state.workspaceLineageUncertaintyByChild ?? {})
  registerStateLineageRecords(state)
  counting = true
  return enumerations
}

// Other hosts' markers are never pruned, so a profile can hold far more of them than the row budget
// while the catalog and report are small. A JS budget stops a loop only after for…in has prepared
// every key; the Store's maintained counts must refuse an oversized record before any key is read.
describe('a report check never enumerates a lineage record past the row budget', () => {
  const harness = createOrchestrationRpcHarness()
  let store: Store
  let primary: string
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-pr-marker-census-'))
    store = createStore()
    const pPath = join(testState.dir, 'p'),
      qPath = join(testState.dir, 'q')
    mkdirSync(pPath, { recursive: true })
    mkdirSync(qPath, { recursive: true })
    for (const [id, path] of [
      ['p', pPath],
      ['q', qPath]
    ]) {
      store.addRepo(
        makeRepo({
          id,
          path,
          gitRemoteIdentity: {
            canonicalKey: `github.com/org/${id}`,
            remoteName: 'origin',
            remoteUrl: `https://github.com/org/${id}`
          }
        })
      )
    }
    primary = `p::${pPath}`
    store.setWorktreeMeta(hostWorktreeTarget({ id: primary, hostId: 'local' }), {
      instanceId: 'primary-instance',
      createdAt: 1
    })
  })
  afterEach(async () => {
    harness.cleanup()
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  /** A fresh, locally owned P worker reports Q#17 through an accepted worker_done. */
  const report = async (current: Store) => {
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
      .prepare('UPDATE dispatch_contexts SET assignee_handle = ? WHERE id = ?')
      .run('term_worker', dispatch.id)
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

  /** `count` markers for children on another host, through the producer every Store path calls. */
  const markOtherHost = (target: Store, count: number, from = 0) => {
    const state = stateOf(target)
    for (let i = from; i < from + count; i++) {
      markLineageUncertainty(state, worktreeWorkspaceKey(`q::/elsewhere/${i}`), 'ssh:other')
    }
  }

  /** One ordinary lineage write, which drops the cached child index. */
  const invalidate = (target: Store, n: number) => {
    const id = `${primary}-child-${n}`
    expect(
      target.setWorktreeLineage(hostWorktreeTarget({ id, hostId: 'local' }), {
        worktreeId: id,
        worktreeInstanceId: `child-${n}`,
        parentWorktreeId: primary,
        parentWorktreeInstanceId: 'primary-instance',
        origin: 'cli',
        capture,
        createdAt: 1
      })
    ).toBeDefined()
  }

  it('enumerates the marker map once at exactly the budget and still warns (control)', async () => {
    markOtherHost(store, LINEAGE_SCAN_ROW_LIMIT)
    const enumerated = instrument(store)
    expect(await report(store)).toEqual(WARNED)
    expect(enumerated.workspaceLineageUncertaintyByChild).toBe(1)
  })

  it.each([LINEAGE_SCAN_ROW_LIMIT + 1, LINEAGE_SCAN_ROW_LIMIT * 10])(
    'refuses %i other-host markers without enumerating them: first, repeated, invalidated and reloaded',
    async (count) => {
      markOtherHost(store, count)
      let enumerated = instrument(store)
      expect(await report(store)).toEqual(UNKNOWN)
      expect(await report(store)).toEqual(UNKNOWN)
      invalidate(store, 1)
      // More markers through the producer after the Store counted the map, then a check.
      markOtherHost(store, 3, count)
      expect(await report(store)).toEqual(UNKNOWN)
      expect(enumerated.workspaceLineageUncertaintyByChild).toBe(0)
      expect(lineageRecordSize(stateOf(store).workspaceLineageUncertaintyByChild!)).toBe(count + 3)

      // Durable: every marker survives the save and the reload, and the reloaded Store's count is
      // exact without a check enumerating it.
      await store.flushPendingOrThrowAsync()
      const reopened = createStore()
      expect(Object.keys(reopened.getWorkspaceLineageUncertainty())).toHaveLength(count + 3)
      expect(lineageRecordSize(stateOf(reopened).workspaceLineageUncertaintyByChild!)).toBe(
        count + 3
      )
      enumerated = instrument(reopened)
      expect(await report(reopened)).toEqual(UNKNOWN)
      invalidate(reopened, 2)
      expect(await report(reopened)).toEqual(UNKNOWN)
      expect(enumerated.workspaceLineageUncertaintyByChild).toBe(0)
    }
  )

  it('builds no child index over lineage records past the budget, cold or after a write', async () => {
    for (let i = 0; i < LINEAGE_SCAN_ROW_LIMIT + 1; i++) {
      invalidate(store, i)
    }
    let enumerated = instrument(store)
    expect(await report(store)).toEqual(UNKNOWN)
    invalidate(store, LINEAGE_SCAN_ROW_LIMIT + 1)
    expect(await report(store)).toEqual(UNKNOWN)
    expect(enumerated.worktreeLineageById).toBe(0)
    expect(enumerated.workspaceLineageByChildKey).toBe(0)
    await store.flushPendingOrThrowAsync()
    const reopened = createStore()
    enumerated = instrument(reopened)
    expect(await report(reopened)).toEqual(UNKNOWN)
    expect(enumerated.worktreeLineageById).toBe(0)
    expect(enumerated.workspaceLineageByChildKey).toBe(0)
  })

  it('keeps every count exact through ordinary Store lineage writes', () => {
    const state = stateOf(store)
    const exact = () => {
      for (const field of RECORDS) {
        const record = state[field]
        if (record) {
          expect([field, lineageRecordSize(record)]).toEqual([field, Object.keys(record).length])
        }
      }
    }
    const child = `${primary}-child-a`
    invalidate(store, 0)
    exact()
    // Cross-store folder link, replaced by a worktree row, then a folder row, then detached.
    expect(
      store.setCrossStoreWorkspaceLineage(
        {
          childWorkspaceKey: worktreeWorkspaceKey(child),
          childInstanceId: 'a',
          parent: {
            installationId: 'other-store',
            workspaceKey: folderWorkspaceKey('remote-folder'),
            instanceId: 'remote-folder'
          },
          origin: 'cli',
          capture,
          createdAt: 1
        },
        'local'
      )
    ).toBeDefined()
    exact()
    store.setWorkspaceLineage({
      childWorkspaceKey: worktreeWorkspaceKey(child),
      childInstanceId: 'a',
      parentWorkspaceKey: worktreeWorkspaceKey(primary),
      parentInstanceId: 'primary-instance',
      origin: 'cli',
      capture,
      createdAt: 1
    })
    exact()
    store.removeWorktreeLineage?.(hostWorktreeTarget({ id: `${primary}-child-0`, hostId: 'local' }))
    exact()
    store.removeProjectForHost({ id: 'p' })
    exact()
    expect(Object.keys(state.worktreeLineageById)).toHaveLength(0)
  })
})
