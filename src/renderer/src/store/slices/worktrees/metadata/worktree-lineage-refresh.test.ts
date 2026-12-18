import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorktreeLineage } from '../../../../../../shared/worktree/lineage-types'
import { createTestStore } from '../../../testing/app-store-test-fixture'
import { refreshWorktreeLineageForTarget } from './worktree-lineage-refresh'

function lineageRow(worktreeId: string, createdAt: number): WorktreeLineage {
  return {
    worktreeId,
    worktreeInstanceId: `${worktreeId}#instance`,
    parentWorktreeId: 'r1::/root',
    parentWorktreeInstanceId: 'r1::/root#instance',
    origin: 'manual',
    capture: { source: 'manual-action', confidence: 'explicit' },
    createdAt
  }
}

type LineageServer = {
  revision: string
  lineage: Record<string, WorktreeLineage>
  seenSince: (string | undefined)[]
  holdNextReply: () => () => void
}

function stubLineageServer(): LineageServer {
  let held: Promise<void> | null = null
  const server: LineageServer = {
    revision: 'epoch:1',
    lineage: { 'r1::/wt1': lineageRow('r1::/wt1', 10) },
    seenSince: [],
    holdNextReply: () => {
      let release = (): void => {}
      held = new Promise<void>((resolve) => {
        release = resolve
      })
      return release
    }
  }
  const listLineage = async (args?: { sinceRevision?: string }) => {
    server.seenSince.push(args?.sinceRevision)
    const { revision, lineage } = server
    const gate = held
    held = null
    await gate
    return args?.sinceRevision === revision
      ? { unchanged: true, revision }
      : { revision, lineage, workspaceLineage: {} }
  }
  vi.stubGlobal('window', { api: { worktrees: { listLineage } } })
  return server
}

describe('refreshWorktreeLineageForTarget local revision gating', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('reuses the applied lineage on unchanged replies and refetches after a store reset or revision bump', async () => {
    const server = stubLineageServer()
    const store = createTestStore()
    const refresh = (): Promise<void> =>
      refreshWorktreeLineageForTarget({ kind: 'local' }, store.setState, store.getState)

    const release = server.holdNextReply()
    const burst = Array.from({ length: 6 }, refresh)
    release()
    await Promise.all(burst)
    const afterBurst = store.getState().worktreeLineageById
    expect(afterBurst).toEqual({ 'r1::/wt1': lineageRow('r1::/wt1', 10) })
    expect(server.seenSince).toEqual([undefined, 'epoch:1'])

    await refresh()
    expect(store.getState().worktreeLineageById).toBe(afterBurst)

    store.setState({ worktreeLineageById: {} })
    await refresh()
    expect(server.seenSince.at(-1)).toBeUndefined()
    expect(store.getState().worktreeLineageById).toEqual({
      'r1::/wt1': lineageRow('r1::/wt1', 10)
    })

    server.revision = 'epoch:2'
    server.lineage = { 'r1::/wt1': lineageRow('r1::/wt1', 20) }
    await refresh()
    expect(store.getState().worktreeLineageById).toEqual({
      'r1::/wt1': lineageRow('r1::/wt1', 20)
    })
  })

  it('does not trust a revision whose reply was merged over a row written mid-request', async () => {
    const server = stubLineageServer()
    const store = createTestStore()
    const refresh = (): Promise<void> =>
      refreshWorktreeLineageForTarget({ kind: 'local' }, store.setState, store.getState)

    const release = server.holdNextReply()
    const pending = refresh()
    store.setState({ worktreeLineageById: { 'r1::/wt1': lineageRow('r1::/wt1', 99) } })
    release()
    await pending
    expect(store.getState().worktreeLineageById['r1::/wt1']?.createdAt).toBe(99)

    await refresh()
    expect(server.seenSince).toEqual([undefined, undefined])
    expect(store.getState().worktreeLineageById['r1::/wt1']?.createdAt).toBe(10)
  })
})
