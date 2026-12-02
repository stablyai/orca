import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every test assigns a store before the mocked module reads it.
const holder = vi.hoisted(() => ({ store: null as unknown as ReturnType<typeof createTestStore> }))
const toastMock = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn(), dismiss: vi.fn() }))

vi.mock('sonner', () => ({ toast: toastMock }))
vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => holder.store.getState(),
    setState: (...args: Parameters<typeof holder.store.setState>) => holder.store.setState(...args),
    subscribe: (...args: Parameters<typeof holder.store.subscribe>) =>
      holder.store.subscribe(...args)
  }
}))

const mockApi = {
  worktrees: { remove: vi.fn(), forgetLocal: vi.fn() },
  hooks: {
    check: vi.fn().mockResolvedValue({ hasHooks: false, hooks: null, mayNeedUpdate: false })
  },
  workspaceCleanup: { recordRemovalSnapshotPrune: vi.fn().mockResolvedValue(undefined) },
  pty: { kill: vi.fn().mockResolvedValue(undefined) },
  runtimeEnvironments: { call: vi.fn() },
  ephemeralVm: { listRuntimes: vi.fn().mockResolvedValue([]), cleanup: vi.fn() }
}
// @ts-expect-error -- minimal window.api stub for the store under test
globalThis.window = { api: mockApi }

import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { TEST_REPO } from '../../../repos/repo.test-fixture'
import { makeWorktree } from '../worktree.test-fixture'
import type { AppState } from '../../../types'
import { composeWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { formatArchiveHookFailure } from '../../../../../../shared/worktree/removal/archive-hook-removal-gate'
import { NESTED_WORKTREE_REMOVAL_PREFIX } from '../../../../../../shared/worktree/removal/nested-removal'
import {
  LOCKED_WORKTREE_REMOVAL_PREFIX,
  RUNNING_AGENT_SESSION_REMOVAL_PREFIX,
  SUBMODULE_REMOVAL_REFUSAL,
  UNSTOPPED_PTY_REMOVAL_PREFIX,
  WORKTREE_TEARDOWN_FORCE_HINT
} from '../../../../../../shared/worktree/removal/removal'
import { readWorktreeSessionTeardownRefusal } from '../../../../../../shared/worktree/removal/session-teardown-refusal'
import { RuntimeRpcCallError } from '../../../../runtime/rpc/calls/runtime-rpc-result'
import { runWorktreeDeleteWithToast } from '@/components/sidebar/workspace-actions/deletion/run-worktree-delete-with-toast'
import { NO_REMOVAL_FAILURE_AFFORDANCES } from './worktree-delete-state-types'
import { WORKTREE_REMOVAL_HOST_CHANGED_ERROR } from '../listing/worktree-slice-constants'
import { resolveWorktreeRemovalFailure } from './worktree-removal-failure'

const LOCAL: ExecutionHostId = 'local'
const PATH = '/repo1-feature'
const ID = `repo1::${PATH}`
const QUALIFIED_KEY = composeWorktreeHostIdentity(LOCAL, ID)

function refusalText(worktreeId: string): string {
  return `${RUNNING_AGENT_SESSION_REMOVAL_PREFIX} ${worktreeId} — could not confirm these closed: 1 agent session (codex). ${WORKTREE_TEARDOWN_FORCE_HINT}`
}

function refusalData(worktreeId: string, observation: 'live' | 'unconfirmed' = 'unconfirmed') {
  return {
    kind: 'worktree-session-teardown-refusal' as const,
    worktreeId,
    observation,
    phase: 'before-checkout-file-deletion' as const
  }
}

function taggedRefusal(worktreeId: string, observation: 'live' | 'unconfirmed' = 'unconfirmed') {
  return {
    worktreeSessionTeardownRefusal: {
      message: refusalText(worktreeId),
      data: refusalData(worktreeId, observation)
    }
  }
}

function archiveIpcError(output: string): Error {
  return new Error(
    `Error invoking remote method 'worktrees:remove': Error: ${formatArchiveHookFailure({
      worktreePath: PATH,
      outcome: 'exited',
      exitCode: 1,
      output
    })}`
  )
}

function deferredReply() {
  let resolve!: (value: unknown) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<unknown>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const fetchWorktrees = vi.fn(async () => undefined)

function seed(worktreeId = ID, path = PATH): void {
  holder.store = createTestStore()
  seedStore(holder.store, {
    worktreesByRepo: {
      repo1: [makeWorktree({ id: worktreeId, repoId: 'repo1', path, hostId: LOCAL })]
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: removal awaits the refresh but never reads its result.
  holder.store.setState({ fetchWorktrees } as unknown as Partial<AppState>)
}

function rows() {
  return holder.store.getState().deleteStateByWorktreeId
}

beforeEach(() => seed())
afterEach(() => vi.clearAllMocks())

describe('typed refusal reaches the store without heuristics', () => {
  it('never settles a lost reply for a tagged refusal whose id looks like one', async () => {
    const markedPath = `/repo1/request timed out/connection interrupted/${UNSTOPPED_PTY_REMOVAL_PREFIX}`
    const markedId = `repo1::${markedPath}`
    seed(markedId, markedPath)
    mockApi.worktrees.remove.mockResolvedValue(taggedRefusal(markedId))
    const result = await holder.store
      .getState()
      .removeWorktree({ id: markedId, executionHostId: LOCAL }, false)
    expect(result).toEqual({
      ok: false,
      error: refusalText(markedId),
      superseded: false,
      failure: {
        canForceDelete: true,
        forceDeleteReason: 'running-agent-session',
        sessionRefusal: true,
        sessionObservation: 'unconfirmed',
        canWaiveArchiveHook: false,
        lockReason: null
      }
    })
    expect(fetchWorktrees).not.toHaveBeenCalled()
  })

  it.each([
    ['an IPC invoke wrapper', `/repo1/Error invoking remote method 'worktrees:remove': Error: x`],
    ['an IPC handler wrapper', `/repo1/Error occurred in handler for 'worktrees:remove': Error: x`],
    ['the preserved-branch lead', '/repo1/x Branches kept after nested deletions: feat-a.']
  ])('keeps a typed refusal raw when its path holds %s', async (_name, markedPath) => {
    const markedId = `repo1::${markedPath}`
    seed(markedId, markedPath)
    mockApi.worktrees.remove.mockResolvedValue(taggedRefusal(markedId))
    const result = await holder.store
      .getState()
      .removeWorktree({ id: markedId, executionHostId: LOCAL }, false)
    expect(result).toMatchObject({
      ok: false,
      error: refusalText(markedId),
      failure: { sessionRefusal: true, forceDeleteReason: 'running-agent-session' }
    })
    expect(rows()[composeWorktreeHostIdentity(LOCAL, markedId)]).toMatchObject({
      error: refusalText(markedId),
      sessionRefusal: true
    })
  })

  it.each([
    ['timeout and connection text', 'request timed out; connection interrupted'],
    ['PTY text', `${UNSTOPPED_PTY_REMOVAL_PREFIX} x — could not confirm`],
    ['a lock line', `${LOCKED_WORKTREE_REMOVAL_PREFIX} Lock reason: busy`],
    ['a submodule refusal', SUBMODULE_REMOVAL_REFUSAL],
    ['the nested marker', `${NESTED_WORKTREE_REMOVAL_PREFIX} ${PATH}/child`]
  ])('decides an IPC-wrapped archive refusal whose output holds %s', async (_name, output) => {
    mockApi.worktrees.remove.mockRejectedValue(archiveIpcError(output))
    const result = await holder.store
      .getState()
      .removeWorktree({ id: ID, executionHostId: LOCAL }, true)
    expect(result.ok).toBe(false)
    expect(!result.ok && result.failure).toEqual({
      canForceDelete: false,
      forceDeleteReason: null,
      sessionRefusal: false,
      canWaiveArchiveHook: true,
      lockReason: null
    })
    expect(rows()[QUALIFIED_KEY]).toMatchObject({
      canWaiveArchiveHook: true,
      forceDeleteReason: null
    })
    expect(rows()[QUALIFIED_KEY]?.lockReason).toBeUndefined()
    expect(fetchWorktrees).not.toHaveBeenCalled()
  })

  it.each([
    [
      'a dirty Git failure whose path holds the archive prefix',
      new Error(
        'Failed to delete worktree at /repo1/Archive hook failed for worktree: x. M  src/index.ts'
      ),
      { forceDeleteReason: 'dirty', canWaiveArchiveHook: false }
    ],
    [
      'a runtime archive code with a non-leading message',
      new RuntimeRpcCallError({
        id: 'worktree.rm',
        ok: false,
        error: { code: 'worktree_archive_hook_failed', message: 'hook refused' },
        _meta: { runtimeId: 'rt' }
      }),
      { forceDeleteReason: null, canWaiveArchiveHook: true }
    ]
  ])('keeps one archive decision for %s', (_name, error, expected) => {
    expect(
      resolveWorktreeRemovalFailure(error, ID, { force: false, allowUnverifiedPtyStop: false })
        .failure
    ).toMatchObject(expected)
  })

  it('reads provenance only from a failed runtime_error envelope', () => {
    const envelope = {
      id: 'worktree.rm',
      ok: false as const,
      error: { code: 'runtime_error', message: refusalText(ID), data: refusalData(ID) },
      _meta: { runtimeId: 'rt' }
    }
    expect(readWorktreeSessionTeardownRefusal(new RuntimeRpcCallError(envelope), ID)).toEqual(
      refusalData(ID)
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a success envelope carried by the error class is the malformed input under test.
    const success = new RuntimeRpcCallError({ ...envelope, ok: true } as unknown as typeof envelope)
    expect(readWorktreeSessionTeardownRefusal(success, ID)).toBeNull()
  })

  it('never lets the forget-local fallback consume a relayed refusal', async () => {
    holder.store = createTestStore()
    seedStore(holder.store, {
      repos: [{ ...TEST_REPO, executionHostId: 'runtime:env-1' }],
      worktreesByRepo: {
        repo1: [makeWorktree({ id: ID, repoId: 'repo1', path: PATH, hostId: 'runtime:env-1' })]
      }
    })
    const suffixed = `${refusalText(ID)} Branches kept after nested deletions: feat-a.`
    const relayed = new RuntimeRpcCallError({
      id: 'worktree.rm',
      ok: false,
      error: { code: 'runtime_error', message: suffixed, data: refusalData(ID) },
      _meta: { runtimeId: 'rt' }
    })
    // An environment transport that chains its own lookup miss would otherwise read as a stale mirror.
    Object.assign(relayed, { cause: new Error('lookup: selector_not_found') })
    mockApi.runtimeEnvironments.call.mockRejectedValue(relayed)
    const result = await holder.store
      .getState()
      .removeWorktree({ id: ID, executionHostId: 'runtime:env-1' }, false)
    expect(mockApi.worktrees.forgetLocal).not.toHaveBeenCalled()
    expect(result).toMatchObject({ ok: false, error: suffixed, failure: { sessionRefusal: true } })
  })
})

describe('attempt ownership', () => {
  it('writes only the current attempt’s failure and reports a superseded one silently', async () => {
    const first = deferredReply()
    const second = deferredReply()
    mockApi.worktrees.remove.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const target = { id: ID, executionHostId: LOCAL }
    const attempt1 = runWorktreeDeleteWithToast(target, 'feature')
    await vi.waitFor(() => expect(mockApi.worktrees.remove).toHaveBeenCalledTimes(1))
    const attempt2 = holder.store.getState().removeWorktree(target, false)
    await vi.waitFor(() => expect(mockApi.worktrees.remove).toHaveBeenCalledTimes(2))
    const secondRow = rows()[QUALIFIED_KEY]
    first.resolve(taggedRefusal(ID, 'live'))
    expect(await attempt1).toBe(false)
    expect(rows()[QUALIFIED_KEY]).toBe(secondRow)
    expect(toastMock.error).not.toHaveBeenCalled()
    expect(toastMock.info).not.toHaveBeenCalled()

    second.reject(new Error('Worktree has uncommitted or untracked changes'))
    expect(await attempt2).toMatchObject({
      ok: false,
      superseded: false,
      failure: { forceDeleteReason: 'dirty', canForceDelete: true, sessionRefusal: false }
    })
    expect(rows()[QUALIFIED_KEY]).toMatchObject({
      isDeleting: false,
      attemptId: secondRow?.attemptId,
      forceDeleteReason: 'dirty'
    })
  })

  it('returns the superseded attempt’s result with no affordances', async () => {
    const first = deferredReply()
    const second = deferredReply()
    mockApi.worktrees.remove.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const target = { id: ID, executionHostId: LOCAL }
    const attempt1 = holder.store.getState().removeWorktree(target, false)
    await vi.waitFor(() => expect(mockApi.worktrees.remove).toHaveBeenCalledTimes(1))
    void holder.store.getState().removeWorktree(target, false)
    await vi.waitFor(() => expect(mockApi.worktrees.remove).toHaveBeenCalledTimes(2))
    first.resolve(taggedRefusal(ID))
    expect(await attempt1).toEqual({
      ok: false,
      error: refusalText(ID),
      failure: NO_REMOVAL_FAILURE_AFFORDANCES,
      superseded: true
    })
    expect(rows()[QUALIFIED_KEY]).toMatchObject({ isDeleting: true, error: null })
    second.resolve({})
  })

  it('keeps an attempt-owned row through an early host refusal and clears a tokenless one', async () => {
    const held = deferredReply()
    mockApi.worktrees.remove.mockReturnValueOnce(held.promise)
    const attempt = holder.store
      .getState()
      .removeWorktree({ id: ID, executionHostId: LOCAL }, false)
    await vi.waitFor(() => expect(mockApi.worktrees.remove).toHaveBeenCalledTimes(1))
    const owned = rows()[QUALIFIED_KEY]
    // On a paired web client the same id routes to its server, so a local-confirmed removal refuses early.
    const refuseEarly = async () => {
      vi.stubGlobal('__ORCA_WEB_CLIENT__', true)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: routing reads only the environment id.
      holder.store.setState({
        runtimeEnvironments: [{ id: 'env-1' }]
      } as unknown as Partial<AppState>)
      try {
        return await holder.store
          .getState()
          .removeWorktree({ id: ID, executionHostId: LOCAL }, false)
      } finally {
        vi.unstubAllGlobals()
        holder.store.setState({ runtimeEnvironments: [] })
      }
    }
    expect(await refuseEarly()).toEqual({
      ok: false,
      error: WORKTREE_REMOVAL_HOST_CHANGED_ERROR,
      failure: NO_REMOVAL_FAILURE_AFFORDANCES,
      superseded: false
    })
    expect(rows()[QUALIFIED_KEY]).toBe(owned)

    held.resolve(taggedRefusal(ID))
    await attempt
    const finished = rows()[QUALIFIED_KEY]
    expect(finished).toMatchObject({ isDeleting: false, sessionRefusal: true })
    await refuseEarly()
    expect(rows()[QUALIFIED_KEY]).toBe(finished)

    // A batch spinner carries no attempt token, so the early refusal still clears it.
    holder.store.setState((s) => ({
      deleteStateByWorktreeId: {
        ...s.deleteStateByWorktreeId,
        [QUALIFIED_KEY]: {
          isDeleting: true,
          executionHostId: LOCAL,
          error: null,
          canForceDelete: false,
          forceDeleteReason: null
        }
      }
    }))
    await refuseEarly()
    expect(rows()[QUALIFIED_KEY]).toBeUndefined()
  })
})

describe('rename retires the old delete state', () => {
  it.each([
    ['a live attempt under the bare key', null, ID],
    ['a live attempt under the host-qualified key', LOCAL, QUALIFIED_KEY]
  ] as const)('%s reports superseded', async (_name, executionHostId, key) => {
    const held = deferredReply()
    mockApi.worktrees.remove.mockReturnValueOnce(held.promise)
    const attempt = holder.store.getState().removeWorktree({ id: ID, executionHostId }, false)
    await vi.waitFor(() => expect(mockApi.worktrees.remove).toHaveBeenCalledTimes(1))
    expect(rows()[key]?.isDeleting).toBe(true)
    holder.store.getState().migrateWorktreeIdentity(ID, `${ID}-renamed`, { executionHostId: LOCAL })
    expect(rows()[key]).toBeUndefined()
    expect(rows()[`${ID}-renamed`]).toBeUndefined()
    held.resolve(taggedRefusal(ID))
    expect(await attempt).toMatchObject({ ok: false, superseded: true })
    expect(rows()[key]).toBeUndefined()
  })

  const row = (executionHostId?: ExecutionHostId) => ({
    isDeleting: false,
    ...(executionHostId ? { executionHostId } : {}),
    error: 'x',
    canForceDelete: false,
    forceDeleteReason: null,
    attemptId: 7
  })
  it.each([
    ['keeps a bare row another host owns', { executionHostId: LOCAL }, row('ssh:ssh-1'), true],
    ['retires a host-unaware bare row for a known owner', { executionHostId: LOCAL }, row(), false],
    ['retires a host-unaware bare row when the owner is ambiguous', {}, row(), false],
    ['keeps a host-stamped bare row when the owner is ambiguous', {}, row(LOCAL), true]
  ] as const)('%s', (_name, options, bareRow, kept) => {
    holder.store.setState({ deleteStateByWorktreeId: { [ID]: bareRow } })
    holder.store.getState().migrateWorktreeIdentity(ID, `${ID}-renamed`, options)
    expect(rows()[ID] !== undefined).toBe(kept)
    expect(rows()[`${ID}-renamed`]).toBeUndefined()
  })
})
