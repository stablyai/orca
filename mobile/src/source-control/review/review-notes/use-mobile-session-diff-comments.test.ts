// Data loss: phone delivery cleanup must check delivered snapshots on the host so a concurrent desktop edit is not deleted.
import { createElement, useRef, useState } from 'react'
import { act, create } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { applyDiffCommentWrite } from '#shared/file-review/diff-comment-mutation'
import type { DiffComment } from '#shared/file-review/diff-comment-types'
import { WorktreeSet } from '#shared/rpc-contract/workspaces/worktree-params'
import {
  createFakeRpcClient,
  rpcSuccess,
  type SentRequest
} from '../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { mountFixture } from '../../../test-support/mount-fixture'
import type { ConnectionState } from '../../../transport/connection/connection-state'
import type { DiffNotesDelivery } from './mobile-review-comment-state'
import { useMobileSessionDiffComments } from './use-mobile-session-diff-comments'

type Scope = Parameters<typeof useMobileSessionDiffComments>[0]

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))
vi.mock('../../../platform/clipboard/clipboard', () => ({
  useClipboardWriter: () => ({ writeText: async () => {} })
}))

const WORKTREE_ID = 'repo-1::/w/feature'

function makeNote(overrides: Partial<DiffComment> = {}): DiffComment {
  return {
    id: 'note-1',
    worktreeId: WORKTREE_ID,
    filePath: 'src/app.ts',
    source: 'diff',
    lineNumber: 12,
    body: 'Original note A',
    createdAt: 1000,
    side: 'modified',
    ...overrides
  }
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function mountSessionDiffComments(initialConnState: ConnectionState = 'connected') {
  const client = createFakeRpcClient()
  let latestActions!: ReturnType<typeof useMobileSessionDiffComments>
  let latestComments: DiffComment[] = []

  const Harness = ({ connState }: { connState: ConnectionState }) => {
    const [diffComments, setDiffComments] = useState<DiffComment[]>([])
    const diffCommentsRef = useRef<DiffComment[]>([])
    const [diffCommentBusy, setDiffCommentBusy] = useState(false)
    const [, setPendingDiffNotesDelivery] = useState<DiffNotesDelivery | null>(null)
    const activeSessionTabIdRef = useRef<string | null>('tab-1')

    latestComments = diffComments
    latestActions = useMobileSessionDiffComments({
      route: mountFixture<Scope['route']>({
        worktreeId: WORKTREE_ID,
        isFloatingWorkspaceRoute: false
      }),
      connection: mountFixture<Scope['connection']>({ client, connState }),
      tabState: mountFixture<Scope['tabState']>({ activeSessionTabIdRef }),
      diffNotes: {
        diffComments,
        setDiffComments,
        diffCommentsRef,
        diffCommentBusy,
        setDiffCommentBusy,
        pendingDiffNotesDelivery: null,
        setPendingDiffNotesDelivery
      },
      feedback: mountFixture<Scope['feedback']>({ showToast: () => true })
    })
    return null
  }

  let tree!: ReturnType<typeof create>
  await act(async () => {
    tree = create(createElement(Harness, { connState: initialConnState }))
  })
  await flushMicrotasks()

  return {
    client,
    actions: () => latestActions,
    comments: () => latestComments,
    setConnState: async (connState: ConnectionState) => {
      await act(async () => {
        tree.update(createElement(Harness, { connState }))
      })
      await flushMicrotasks()
    },
    unmount: () => {
      act(() => {
        tree.unmount()
      })
    }
  }
}

function applyHostWorktreeSet(
  hostNotes: DiffComment[],
  request: SentRequest,
  { stripDeliveredSnapshots = false } = {}
): DiffComment[] {
  expect(request.method).toBe('worktree.set')
  const parsed = WorktreeSet.parse(request.args[1])
  const updated = applyDiffCommentWrite(hostNotes, {
    diffComments: parsed.diffComments,
    diffCommentsBase: parsed.diffCommentsBase,
    deliveredDiffCommentSnapshots: stripDeliveredSnapshots
      ? undefined
      : parsed.deliveredDiffCommentSnapshots
  })
  return updated ?? hostNotes
}

it('preserves a concurrent desktop edit after reconnect reload reads the pre-edit note', async () => {
  const noteA = makeNote()
  const noteB = makeNote({ body: 'Desktop edit B', updatedAt: 2000 })
  let hostNotes: DiffComment[] = [noteA]

  const session = await mountSessionDiffComments('connected')
  expect(session.client.requests).toHaveLength(1)
  expect(session.client.requests[0]!.method).toBe('worktree.show')
  await act(async () => {
    session.client.requests[0]!.resolve(rpcSuccess('1', { worktree: { diffComments: hostNotes } }))
  })
  expect(session.comments()).toEqual([noteA])

  // Phone disconnects while sending noteA, clearing displayed notes; then reconnects and queues reload.
  await session.setConnState('disconnected')
  expect(session.comments()).toEqual([])

  await session.setConnState('connected')
  expect(session.client.requests).toHaveLength(2)
  const reconnectReload = session.client.requests[1]!
  expect(reconnectReload.method).toBe('worktree.show')

  // Host reads noteA for the reconnect reload, then desktop edits noteA -> noteB before cleanup arrives.
  const staleReloadSnapshot = [...hostNotes]
  hostNotes = [noteB]

  let cleanupPromise!: Promise<void>
  await act(async () => {
    cleanupPromise = session.actions().clearDeliveredDiffComments([noteA])
  })

  // Reconnect reload delivers the pre-edit noteA snapshot.
  await act(async () => {
    reconnectReload.resolve(rpcSuccess('2', { worktree: { diffComments: staleReloadSnapshot } }))
  })
  await flushMicrotasks()

  // Resolve the phone's cleanup write against the real host merge logic.
  expect(session.client.requests).toHaveLength(3)
  const cleanupRequest = session.client.requests[2]!
  hostNotes = applyHostWorktreeSet(hostNotes, cleanupRequest)
  await act(async () => {
    cleanupRequest.resolve(rpcSuccess('3', { worktree: { diffComments: hostNotes } }))
    await cleanupPromise
  })

  expect(hostNotes).toEqual([noteB])
  expect(session.comments()).toEqual([noteB])
  session.unmount()
})

it('preserves a concurrent desktop edit during a normal connected send and shows it on the phone', async () => {
  const noteA = makeNote()
  const noteB = makeNote({ body: 'Desktop edit B', updatedAt: 2000 })
  let hostNotes: DiffComment[] = [noteA]

  const session = await mountSessionDiffComments('connected')
  await act(async () => {
    session.client.requests[0]!.resolve(rpcSuccess('1', { worktree: { diffComments: hostNotes } }))
  })
  expect(session.comments()).toEqual([noteA])

  // Desktop edits noteA -> noteB while the prompt is in flight.
  hostNotes = [noteB]

  let cleanupPromise!: Promise<void>
  await act(async () => {
    cleanupPromise = session.actions().clearDeliveredDiffComments([noteA])
  })
  await flushMicrotasks()

  expect(session.client.requests).toHaveLength(2)
  const cleanupRequest = session.client.requests[1]!
  hostNotes = applyHostWorktreeSet(hostNotes, cleanupRequest)
  await act(async () => {
    cleanupRequest.resolve(rpcSuccess('2', { worktree: { diffComments: hostNotes } }))
    await cleanupPromise
  })

  expect(hostNotes).toEqual([noteB])
  expect(session.comments()).toEqual([noteB])
  session.unmount()
})

it('removes an unedited desktop note whose source field is omitted on the host', async () => {
  const hostNoteWithoutSource: DiffComment = makeNote({ source: undefined })
  let hostNotes: DiffComment[] = [hostNoteWithoutSource]

  const session = await mountSessionDiffComments('connected')
  await act(async () => {
    session.client.requests[0]!.resolve(rpcSuccess('1', { worktree: { diffComments: hostNotes } }))
  })
  const loaded = session.comments()
  expect(loaded).toHaveLength(1)

  let cleanupPromise!: Promise<void>
  await act(async () => {
    cleanupPromise = session.actions().clearDeliveredDiffComments(loaded)
  })
  await flushMicrotasks()

  expect(session.client.requests).toHaveLength(2)
  const cleanupRequest = session.client.requests[1]!
  hostNotes = applyHostWorktreeSet(hostNotes, cleanupRequest)
  await act(async () => {
    cleanupRequest.resolve(rpcSuccess('2', { worktree: { diffComments: hostNotes } }))
    await cleanupPromise
  })

  expect(hostNotes).toEqual([])
  expect(session.comments()).toEqual([])
  expect(session.client.requests).toHaveLength(2)
  session.unmount()
})

it('falls back to diffCommentsBase when an older host strips deliveredDiffCommentSnapshots', async () => {
  const noteA = makeNote({ id: 'note-a', body: 'Delivered A' })
  const noteC = makeNote({ id: 'note-c', body: 'Added on desktop' })
  let hostNotes: DiffComment[] = [noteA]

  const session = await mountSessionDiffComments('connected')
  await act(async () => {
    session.client.requests[0]!.resolve(rpcSuccess('1', { worktree: { diffComments: hostNotes } }))
  })

  // Desktop added noteC before cleanup arrives on an older host that strips deliveredDiffCommentSnapshots.
  hostNotes = [noteA, noteC]

  let cleanupPromise!: Promise<void>
  await act(async () => {
    cleanupPromise = session.actions().clearDeliveredDiffComments([noteA])
  })
  await flushMicrotasks()

  expect(session.client.requests).toHaveLength(2)
  const snapshotRequest = session.client.requests[1]!
  hostNotes = applyHostWorktreeSet(hostNotes, snapshotRequest, { stripDeliveredSnapshots: true })
  await act(async () => {
    snapshotRequest.resolve(rpcSuccess('2', { worktree: { diffComments: hostNotes } }))
  })
  await flushMicrotasks()

  // Mobile sees noteA is still present unchanged and sends the legacy base-merged cleanup with failWhenDisconnected.
  expect(session.client.requests).toHaveLength(3)
  const fallbackRequest = session.client.requests[2]!
  expect(fallbackRequest.args[2]).toMatchObject({ failWhenDisconnected: true })
  hostNotes = applyHostWorktreeSet(hostNotes, fallbackRequest, { stripDeliveredSnapshots: true })
  await act(async () => {
    fallbackRequest.resolve(rpcSuccess('3', { worktree: { diffComments: hostNotes } }))
    await cleanupPromise
  })

  expect(hostNotes).toEqual([noteC])
  expect(session.comments()).toEqual([noteC])
  session.unmount()
})

it('skips the legacy fallback write when an older host already holds a desktop edit', async () => {
  const noteA = makeNote({ id: 'note-a', body: 'Delivered A' })
  const noteB = makeNote({ id: 'note-a', body: 'Desktop edit B', updatedAt: 2000 })
  let hostNotes: DiffComment[] = [noteA]

  const session = await mountSessionDiffComments('connected')
  await act(async () => {
    session.client.requests[0]!.resolve(rpcSuccess('1', { worktree: { diffComments: hostNotes } }))
  })

  hostNotes = [noteB]

  let cleanupPromise!: Promise<void>
  await act(async () => {
    cleanupPromise = session.actions().clearDeliveredDiffComments([noteA])
  })
  await flushMicrotasks()

  expect(session.client.requests).toHaveLength(2)
  const snapshotRequest = session.client.requests[1]!
  hostNotes = applyHostWorktreeSet(hostNotes, snapshotRequest, { stripDeliveredSnapshots: true })
  await act(async () => {
    snapshotRequest.resolve(rpcSuccess('2', { worktree: { diffComments: hostNotes } }))
    await cleanupPromise
  })

  expect(session.client.requests).toHaveLength(2)
  expect(hostNotes).toEqual([noteB])
  expect(session.comments()).toEqual([noteB])
  session.unmount()
})

it('does not trigger older-host fallback when a new host keeps a note differing only by whitespace', async () => {
  const noteA = makeNote({ id: 'note-a', body: 'Original note A' })
  const whitespaceEdit = makeNote({ id: 'note-a', body: 'Original note A ' })
  let hostNotes: DiffComment[] = [noteA]

  const session = await mountSessionDiffComments('connected')
  await act(async () => {
    session.client.requests[0]!.resolve(rpcSuccess('1', { worktree: { diffComments: hostNotes } }))
  })

  hostNotes = [whitespaceEdit]

  let cleanupPromise!: Promise<void>
  await act(async () => {
    cleanupPromise = session.actions().clearDeliveredDiffComments([noteA])
  })
  await flushMicrotasks()

  expect(session.client.requests).toHaveLength(2)
  const snapshotRequest = session.client.requests[1]!
  hostNotes = applyHostWorktreeSet(hostNotes, snapshotRequest)
  await act(async () => {
    snapshotRequest.resolve(rpcSuccess('2', { worktree: { diffComments: hostNotes } }))
    await cleanupPromise
  })

  expect(session.client.requests).toHaveLength(2)
  expect(hostNotes).toEqual([whitespaceEdit])
  session.unmount()
})

it('keeps unrelated notes when a reply omits diffComments', async () => {
  const noteA = makeNote({ id: 'note-a', body: 'Delivered A' })
  const noteC = makeNote({ id: 'note-c', body: 'Unsent C' })
  const session = await mountSessionDiffComments('connected')
  await act(async () => {
    session.client.requests[0]!.resolve(
      rpcSuccess('1', { worktree: { diffComments: [noteA, noteC] } })
    )
  })

  let cleanupPromise!: Promise<void>
  await act(async () => {
    cleanupPromise = session.actions().clearDeliveredDiffComments([noteA])
  })
  await flushMicrotasks()

  expect(session.client.requests).toHaveLength(2)
  await act(async () => {
    session.client.requests[1]!.resolve(rpcSuccess('2', { worktree: {} }))
    await cleanupPromise
  })

  expect(session.comments()).toEqual([noteC])
  session.unmount()
})

it('restores delivered notes when cleanup fails and still clears after a failed optimistic delete', async () => {
  const noteA = makeNote({ id: 'note-a', body: 'Delivered A' })
  const noteB = makeNote({ id: 'note-a', body: 'Desktop edit B', updatedAt: 2000 })
  let hostNotes: DiffComment[] = [noteA]

  const session = await mountSessionDiffComments('connected')
  await act(async () => {
    session.client.requests[0]!.resolve(rpcSuccess('1', { worktree: { diffComments: hostNotes } }))
  })

  // Cleanup fails -> noteA reappears on screen.
  let failedCleanup!: Promise<void>
  await act(async () => {
    failedCleanup = session.actions().clearDeliveredDiffComments([noteA])
  })
  await flushMicrotasks()
  expect(session.comments()).toEqual([])

  await act(async () => {
    session.client.requests[1]!.reject(new Error('network lost'))
    await failedCleanup
  })
  expect(session.comments()).toEqual([noteA])

  // An optimistic delete hides noteA while in flight, then fails; queued cleanup still runs and preserves desktop edit B.
  let failedDelete!: Promise<void>
  await act(async () => {
    failedDelete = session.actions().deleteDiffCommentForFile(noteA.id)
  })
  await flushMicrotasks()
  expect(session.comments()).toEqual([])

  hostNotes = [noteB]

  let queuedCleanup!: Promise<void>
  await act(async () => {
    queuedCleanup = session.actions().clearDeliveredDiffComments([noteA])
  })
  await flushMicrotasks()

  await act(async () => {
    session.client.requests[2]!.reject(new Error('delete refused'))
    await failedDelete
  })
  await flushMicrotasks()

  expect(session.client.requests).toHaveLength(4)
  const cleanupRequest = session.client.requests[3]!
  hostNotes = applyHostWorktreeSet(hostNotes, cleanupRequest)
  await act(async () => {
    cleanupRequest.resolve(rpcSuccess('4', { worktree: { diffComments: hostNotes } }))
    await queuedCleanup
  })

  expect(hostNotes).toEqual([noteB])
  expect(session.comments()).toEqual([noteB])
  session.unmount()
})
