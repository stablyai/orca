import {
  deliveredSuppressionCountForTests,
  diffCommentSendKey,
  isDeliveredNoteSuppressed,
  releaseDeliveredNotesNotHeld,
  suppressDeliveredNotesForSession
} from '@/components/notes/delivery/notes-send-in-flight'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearRuntimeCompatibilityCache } from '../../../runtime/rpc/compatibility/runtime-compatibility-cache'
import { clearRuntimeEnvironmentConnectionGenerations } from '../runtime-status/runtime-status-connection-generation'
import {
  note,
  resetFolderNoteTestState,
  runtimeEnvironmentCall,
  setupFolderNotes
} from './folder-note-test-harness'
import type { DiffComment } from '../../../../../shared/file-review/diff-comment-types'
import type { FolderDiffCommentMergeRequest } from '../../../../../shared/file-review/folder-diff-comment-merge'
import { diffCommentOwnerKey } from './diff-comment-owner'
import { isFolderNoteProtectionActive } from './folder-note-protection'

let errSpy: ReturnType<typeof vi.spyOn>
let warnSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  vi.clearAllMocks()
  clearRuntimeCompatibilityCache()
  clearRuntimeEnvironmentConnectionGenerations()
  resetFolderNoteTestState()
  errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  errSpy.mockRestore()
  warnSpy.mockRestore()
})

function deferred() {
  let resolve: () => void = () => {}
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const delivered = () => ({ ...note('X', 'delivered'), updatedAt: 10 })
const peerCopy = () => ({ ...delivered(), body: 'peer', updatedAt: 11 })
const runtimeCalls = (method: string) =>
  runtimeEnvironmentCall.mock.calls.filter(([args]) => args.method === method).length

/** The Remove action of the last toast shown, as the real toast would run it. */
async function lastToastRemove(): Promise<() => void> {
  const { toast } = await import('sonner')
  const calls: readonly unknown[][] = vi.mocked(toast.error).mock.calls
  const options = calls.at(-1)?.[1]
  if (typeof options !== 'object' || options === null || !('action' in options)) {
    throw new Error('Expected a toast with an action')
  }
  const { action } = options
  if (typeof action !== 'object' || action === null || !('onClick' in action)) {
    throw new Error('Expected the Remove action')
  }
  const { onClick } = action
  if (typeof onClick !== 'function') {
    throw new Error('Expected a Remove handler')
  }
  return () => onClick()
}

describe('protected delivered cleanup overtaken by a newer observation', () => {
  it.each([
    ['local', 'absent'],
    ['local', 're-added'],
    ['paired', 'absent'],
    ['paired', 're-added']
  ] as const)(
    'refuses the queued edits of the removed revision on a %s copy when the note is %s',
    async (kind, peer) => {
      const original = delivered()
      const { host, owner, shown, clearDelivered, failOnce, edit, startCatalogFetch } =
        setupFolderNotes(kind, [original])
      await failOnce()
      if (kind === 'local') {
        await vi.waitFor(() => expect(host.effects.reads).toBe(1))
        // The read's host list (and its fence) lands before the fetch below is claimed.
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
      const reads = host.effects.reads
      // A catalog fetch sampled before the cleanup reaches the host, accepted before its reply.
      const list = startCatalogFetch()
      const reply = deferred()
      host.mergeReplyGate = reply.promise
      const merges = host.effects.merges
      const cleared = clearDelivered([original])
      await vi.waitFor(() => expect(host.effects.merges).toBe(merges + 1))
      const edited = edit(original.id, 'edited')
      const editedAgain = edit(original.id, 'edited again')
      if (peer === 're-added') {
        host.peer(() => [peerCopy()])
      }
      await list.deliver()
      reply.resolve()

      expect(await cleared).toBe(true)
      expect(await edited).toBe(false)
      expect(await editedAgain).toBe(false)
      const kept = peer === 're-added' ? ['X=peer'] : []
      // Neither edit reached the host: the peer's re-add survives, and an absent note stays absent.
      expect(host.notes()).toEqual(kept)
      expect(host.effects.merges).toBe(merges + 1)
      expect(host.effects.ordinary).toBe(0)
      const removedKey = diffCommentSendKey(owner(), original)
      if (kind === 'local') {
        // A local copy reads once at its quiet tail; that host list settles display and Send.
        await vi.waitFor(() => expect(shown()).toEqual(kept))
        expect(host.effects.reads).toBeGreaterThan(reads)
        expect(isDeliveredNoteSuppressed(removedKey)).toBe(false)
        expect(deliveredSuppressionCountForTests()).toBe(0)
      } else {
        // A paired copy never reads on its own: it shows what the fetch listed, held out of Send.
        expect(shown()).toEqual(['X=delivered'])
        expect(host.effects.reads).toBe(0)
        expect(isDeliveredNoteSuppressed(removedKey)).toBe(true)
      }
      if (peer === 're-added') {
        expect(isDeliveredNoteSuppressed(diffCommentSendKey(owner(), peerCopy()))).toBe(false)
      }
    }
  )

  it('refuses the edit when an out-of-band list reseeded the floor before the reply', async () => {
    const original = delivered()
    const { host, store, owner, shown, clearDelivered, failOnce, edit } = setupFolderNotes(
      'local',
      [original]
    )
    await failOnce()
    await vi.waitFor(() => expect(host.effects.reads).toBe(1))
    const reply = deferred()
    host.mergeReplyGate = reply.promise
    const merges = host.effects.merges
    const cleared = clearDelivered([original])
    await vi.waitFor(() => expect(host.effects.merges).toBe(merges + 1))
    // A stale list lands outside the queue; the edit is made on it.
    store.setState((state) => ({
      folderWorkspaces: state.folderWorkspaces.map((row) =>
        row.id === 'folder-1' ? { ...row, diffComments: [delivered()] } : row
      )
    }))
    const edited = edit(original.id, 'edited')
    reply.resolve()

    expect(await cleared).toBe(true)
    expect(await edited).toBe(false)
    expect(host.notes()).toEqual([])
    await vi.waitFor(() => expect(shown()).toEqual([]))
    expect(isDeliveredNoteSuppressed(diffCommentSendKey(owner(), original))).toBe(false)
  })

  it('refuses the edit made on a row that was replaced while the reply was held', async () => {
    const original = delivered()
    const { host, store, clearDelivered, failOnce, edit } = setupFolderNotes('local', [original])
    await failOnce()
    await vi.waitFor(() => expect(host.effects.reads).toBe(1))
    const reply = deferred()
    host.mergeReplyGate = reply.promise
    const merges = host.effects.merges
    const cleared = clearDelivered([original])
    await vi.waitFor(() => expect(host.effects.merges).toBe(merges + 1))
    const edited = edit(original.id, 'edited')
    store.setState((state) => ({
      folderWorkspaces: state.folderWorkspaces.map((row) =>
        row.id === 'folder-1' ? { ...row, createdAt: 8, diffComments: [] } : row
      )
    }))
    reply.resolve()

    expect(await cleared).toBe(true)
    expect(await edited).toBe(false)
    expect(host.notes()).toEqual([])
    expect(host.effects.merges).toBe(merges + 1)
    expect(deliveredSuppressionCountForTests()).toBe(0)
  })
})

/** A protected copy whose cleanup of the delivered X has reached the host; its reply is held. */
async function cleanupAwaitingReply(
  kind: 'local' | 'paired',
  cleanupReply: 'ok' | 'drop-ack' | 'bad-reply' | 'no-snapshot' | 'refuse',
  saved: DiffComment[] = [delivered()]
) {
  const setup = setupFolderNotes(kind, saved)
  const { host, failOnce, clearDelivered } = setup
  await failOnce()
  if (kind === 'local') {
    await vi.waitFor(() => expect(host.effects.reads).toBe(1))
  }
  const reply = deferred()
  host.mergeReplyGate = reply.promise
  host.nextMerges = [cleanupReply]
  const merges = host.effects.merges
  const requests = host.requests.length
  const cleared = clearDelivered([delivered()])
  await vi.waitFor(() => expect(host.requests.length).toBe(requests + 1))
  // A committed removal lands before anything below runs; a refused one never writes.
  await vi.waitFor(() =>
    expect(host.effects.merges).toBe(cleanupReply === 'refuse' ? merges : merges + 1)
  )
  const answer = (nextReply?: Promise<void>) => {
    host.mergeReplyGate = nextReply
    reply.resolve()
  }
  return { ...setup, cleared, merges, requests, answer }
}

const sentMerges = (requests: readonly FolderDiffCommentMergeRequest[]) =>
  requests.filter((request) => request.mode === 'merge')

describe('protected delivered cleanup on its own floor', () => {
  it.each(['local', 'paired'] as const)(
    'turns only the first direct edit into add-if-absent on a %s copy',
    async (kind) => {
      const { host, edit, cleared, answer } = await cleanupAwaitingReply(kind, 'ok')
      const first = edit('X', 'first')
      const second = edit('X', 'second')
      answer()

      expect(await cleared).toBe(true)
      expect(await first).toBe(true)
      expect(await second).toBe(true)
      expect(host.notes()).toEqual(['X=second'])
    }
  )

  it.each([
    ['local', 'ok'],
    ['local', 'no-snapshot'],
    ['paired', 'ok'],
    ['paired', 'no-snapshot']
  ] as const)(
    'keeps a peer re-add over two edits when the first loses on a %s copy (receipt %s)',
    async (kind, receipt) => {
      const { host, edit, cleared, answer, requests } = await cleanupAwaitingReply(kind, receipt)
      const first = edit('X', 'first')
      const second = edit('X', 'second')
      host.peer(() => [peerCopy()])
      answer()

      expect(await cleared).toBe(true)
      // The first edit was sent as add-if-absent and lost to the peer; the second rested on it.
      expect(await first).toBe(false)
      expect(await second).toBe(false)
      expect(host.notes()).toEqual(['X=peer'])
      const sent = sentMerges(host.requests.slice(requests))
      expect(sent).toHaveLength(1)
      expect(sent[0].diffCommentsBase).toEqual([])
      expect(sent[0].diffComments.map((entry) => entry.body)).toEqual(['first'])
      expect(host.effects.ordinary).toBe(0)
    }
  )

  it.each([
    ['local', 'ok', true],
    ['local', 'no-snapshot', true],
    ['paired', 'ok', true],
    ['paired', 'no-snapshot', true],
    ['local', 'no-snapshot', false],
    ['paired', 'no-snapshot', false]
  ] as const)(
    'gates an edit queued during the promoted add on a %s copy (receipt %s, peer %s)',
    async (kind, receipt, peer) => {
      const { host, edit, cleared, answer, requests, shown } = await cleanupAwaitingReply(
        kind,
        receipt
      )
      const first = edit('X', 'first')
      if (peer) {
        host.peer(() => [peerCopy()])
      }
      const addReply = deferred()
      host.nextMerges.push(receipt)
      answer(addReply.promise)
      expect(await cleared).toBe(true)
      await vi.waitFor(() => expect(sentMerges(host.requests.slice(requests))).toHaveLength(1))
      expect(shown()).toEqual(['X=first'])

      const second = edit('X', 'second')
      host.mergeReplyGate = undefined
      addReply.resolve()

      expect(await first).toBe(!peer)
      expect(await second).toBe(!peer)
      expect(host.notes()).toEqual([peer ? 'X=peer' : 'X=second'])
      const sent = sentMerges(host.requests.slice(requests))
      expect(sent[0].diffCommentsBase).toEqual([])
      expect(sent.map((request) => request.diffComments.map((entry) => entry.body))).toEqual(
        peer ? [['first']] : [['first'], ['second']]
      )
    }
  )

  it('keeps a removed revision out of the paired display after a snapshot-free add loses', async () => {
    const { host, edit, cleared, answer, shown, requests, startCatalogFetch } =
      await cleanupAwaitingReply('paired', 'no-snapshot', [delivered(), note('Y', 'untouched', 2)])
    const promoted = edit('X', 'promoted')
    host.peer((notes) => [...notes, peerCopy()])
    host.nextMerges.push('no-snapshot')
    answer()

    expect(await cleared).toBe(true)
    expect(await promoted).toBe(false)
    expect(sentMerges(host.requests.slice(requests))[0].diffCommentsBase).toEqual([])
    const shownAfterLoss = shown()
    const staleEditSaved = await edit('X', 'stale replacement')
    expect({
      shown: shownAfterLoss,
      saved: staleEditSaved,
      host: host.notes(),
      merges: sentMerges(host.requests.slice(requests)).length
    }).toEqual({
      shown: ['Y=untouched'],
      saved: false,
      host: ['Y=untouched', 'X=peer'],
      merges: 1
    })

    await startCatalogFetch().deliver()
    expect(shown()).toEqual(['Y=untouched', 'X=peer'])
    expect(await edit('X', 'based on peer')).toBe(true)
    expect(host.notes()).toEqual(['Y=untouched', 'X=based on peer'])
  })

  it('reports the younger edit as not saved when the host refuses it, keeping the removal', async () => {
    const original = delivered()
    const { host, owner, clearDelivered, failOnce, edit } = setupFolderNotes('local', [original])
    await failOnce()
    await vi.waitFor(() => expect(host.effects.reads).toBe(1))
    const reply = deferred()
    host.mergeReplyGate = reply.promise
    host.nextMerges = ['ok', 'refuse']
    const merges = host.effects.merges
    const cleared = clearDelivered([original])
    await vi.waitFor(() => expect(host.effects.merges).toBe(merges + 1))
    const edited = edit(original.id, 'edited')
    host.mergeReplyGate = undefined
    reply.resolve()

    expect(await cleared).toBe(true)
    expect(await edited).toBe(false)
    expect(host.notes()).toEqual([])
    expect(host.effects.ordinary).toBe(0)
    expect(isDeliveredNoteSuppressed(diffCommentSendKey(owner(), original))).toBe(false)
  })
})

describe('protected delivered cleanup whose removal committed but whose reply did not check', () => {
  it.each([
    ['local', 'drop-ack'],
    ['local', 'bad-reply'],
    ['paired', 'drop-ack'],
    ['paired', 'bad-reply']
  ] as const)(
    'refuses the edits made from the delivered revision on a %s copy (%s), keeping the peer re-add',
    async (kind, cleanupReply) => {
      const { host, edit, cleared, answer, merges, requests, shown } = await cleanupAwaitingReply(
        kind,
        cleanupReply
      )
      const edited = edit('X', 'edited')
      const editedAgain = edit('X', 'edited again')
      host.peer(() => [peerCopy()])
      expect(shown()).toEqual(['X=edited again'])
      answer()

      expect(await cleared).toBe(false)
      expect(await edited).toBe(false)
      expect(await editedAgain).toBe(false)
      expect(host.notes()).toEqual(['X=peer'])
      if (kind === 'paired') {
        expect(shown()).toEqual(['X=delivered'])
      }
      // Only the cleanup reached the host: no edit was sent over the peer's note.
      expect(host.effects.merges).toBe(merges + 1)
      expect(sentMerges(host.requests.slice(requests))).toEqual([])
      expect(host.effects.ordinary).toBe(0)
    }
  )

  it.each(['local', 'paired'] as const)(
    'keeps an edit to another note and a fresh edit of the peer note on a %s copy',
    async (kind) => {
      const { host, edit, refresh, cleared, answer } = await cleanupAwaitingReply(
        kind,
        'drop-ack',
        [delivered(), note('Y', 'y', 2)]
      )
      const stale = edit('X', 'stale')
      const other = edit('Y', 'y2')
      host.peer((notes) => [...notes, peerCopy()])
      // The display shows the peer's note; the user edits that one.
      refresh()
      const fresh = edit('X', 'on peer')
      answer()

      expect(await cleared).toBe(false)
      expect(await stale).toBe(false)
      expect(await other).toBe(true)
      expect(await fresh).toBe(true)
      expect(host.notes()).toEqual(['Y=y2', 'X=on peer'])
    }
  )

  it.each(['local', 'paired'] as const)(
    'sends the edit when the host refused the cleanup before writing on a %s copy',
    async (kind) => {
      const { host, edit, cleared, answer } = await cleanupAwaitingReply(kind, 'refuse')
      const edited = edit('X', 'edited')
      answer()

      expect(await cleared).toBe(false)
      expect(await edited).toBe(true)
      expect(host.notes()).toEqual(['X=edited'])
    }
  )
})

describe('protected delivered cleanup refused by an older paired host', () => {
  it('runs the toast Remove action as another protected cleanup, never a replacement', async () => {
    const original = delivered()
    const { host, owner, clearDelivered, failOnce } = setupFolderNotes('paired-older', [original])
    await failOnce()
    const { toast } = await import('sonner')
    const updates = runtimeCalls('folderWorkspace.update')
    const handoffs = runtimeCalls('folderWorkspace.mergeDiffComments')
    expect(await clearDelivered([original])).toBe(false)
    expect(runtimeCalls('folderWorkspace.mergeDiffComments')).toBe(handoffs + 1)
    const toasts = vi.mocked(toast.error).mock.calls.length

    const remove = await lastToastRemove()
    remove()

    await vi.waitFor(() =>
      expect(runtimeCalls('folderWorkspace.mergeDiffComments')).toBe(handoffs + 2)
    )
    await vi.waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(toasts + 1))
    expect(runtimeCalls('folderWorkspace.update')).toBe(updates)
    expect(host.effects.ordinary).toBe(0)
    expect(host.row.diffComments).toEqual([original])
    expect(isDeliveredNoteSuppressed(diffCommentSendKey(owner(), original))).toBe(true)
    expect(deliveredSuppressionCountForTests()).toBe(1)
  })
})

describe('delivered revisions held out of Send: bounded lifetime', () => {
  it('keeps one entry through repeated refusal and releases it once a host list supersedes it', async () => {
    const original = delivered()
    const { host, owner, clearDelivered, failOnce, startCatalogFetch, edit } = setupFolderNotes(
      'local',
      [original]
    )
    await failOnce()
    host.nextMerges = ['refuse', 'refuse', 'refuse']
    expect(await clearDelivered([original])).toBe(false)
    await startCatalogFetch().deliver()
    expect(await clearDelivered([original])).toBe(false)
    expect(await clearDelivered([original])).toBe(false)
    expect(deliveredSuppressionCountForTests()).toBe(1)
    expect(isDeliveredNoteSuppressed(diffCommentSendKey(owner(), original))).toBe(true)

    // The acknowledged edit's host list holds another revision of X: the delivered one is gone.
    expect(await edit(original.id, 'edited')).toBe(true)
    expect(deliveredSuppressionCountForTests()).toBe(0)
    expect(isDeliveredNoteSuppressed(diffCommentSendKey(owner(), original))).toBe(false)
  })

  it('retires the entry of a row incarnation that ended', async () => {
    const original = delivered()
    const { store, owner, clearDelivered, failOnce } = setupFolderNotes('paired-older', [original])
    await failOnce()
    expect(await clearDelivered([original])).toBe(false)
    const key = diffCommentSendKey(owner(), original)
    expect(isDeliveredNoteSuppressed(key)).toBe(true)

    store.setState((state) => ({
      folderWorkspaces: state.folderWorkspaces.map((row) =>
        row.id === 'folder-1' ? { ...row, createdAt: 8 } : row
      )
    }))

    expect(isDeliveredNoteSuppressed(key)).toBe(false)
    expect(deliveredSuppressionCountForTests()).toBe(0)
  })

  it('sweeps dead incarnations on the next hold and keeps other copies on a host list', () => {
    const { owner } = setupFolderNotes('local', [])
    const other = { ...owner(), worktreeId: `${owner().worktreeId}-other` }
    let alive = true
    suppressDeliveredNotesForSession(owner(), [delivered()], () => alive)
    suppressDeliveredNotesForSession(other, [delivered()], () => true)
    expect(deliveredSuppressionCountForTests()).toBe(2)

    // A host list for this copy says nothing about another copy's revisions.
    releaseDeliveredNotesNotHeld(owner(), [delivered()])
    expect(deliveredSuppressionCountForTests()).toBe(2)
    releaseDeliveredNotesNotHeld(owner(), [peerCopy()])
    expect(deliveredSuppressionCountForTests()).toBe(1)

    suppressDeliveredNotesForSession(owner(), [delivered()], () => alive)
    alive = false
    suppressDeliveredNotesForSession(owner(), [note('Y', 'y', 2)], () => true)
    expect(deliveredSuppressionCountForTests()).toBe(2)
    expect(isDeliveredNoteSuppressed(diffCommentSendKey(owner(), delivered()))).toBe(false)
    expect(isDeliveredNoteSuppressed(diffCommentSendKey(other, delivered()))).toBe(true)
  })
})

describe('protection lifecycle after an acknowledged cleanup', () => {
  it('stays armed after a cleanup alone and ends only after an acknowledged action', async () => {
    const original = delivered()
    const { host, owner, clearDelivered, failOnce, add } = setupFolderNotes('local', [
      original,
      note('Y', 'y', 2)
    ])
    await failOnce()
    await vi.waitFor(() => expect(host.effects.reads).toBe(1))
    const copyKey = diffCommentOwnerKey(owner())

    expect(await clearDelivered([original])).toBe(true)
    // The cleanup's receipt is a host list, but it is not the protected write that failed.
    expect(isFolderNoteProtectionActive(copyKey)).toBe(true)
    expect(host.effects.reads).toBe(1)
    expect(deliveredSuppressionCountForTests()).toBe(0)

    expect(await add('later', 3)).not.toBeNull()
    await vi.waitFor(() => expect(isFolderNoteProtectionActive(copyKey)).toBe(false))
  })

  it('ends a paired acknowledged tail on the cleanup list, and an older fetch never reshows the note', async () => {
    const original = delivered()
    const { host, owner, shown, clearDelivered, failOnce, edit, startCatalogFetch } =
      setupFolderNotes('paired', [original, note('Y', 'y', 2)])
    await failOnce()
    const copyKey = diffCommentOwnerKey(owner())
    // An acknowledged edit overtaken by a fetch: the tail is acknowledged but unreconciled.
    const editReply = deferred()
    host.mergeReplyGate = editReply.promise
    const edited = edit('Y', 'y2')
    await vi.waitFor(() => expect(host.effects.merges).toBe(1))
    await startCatalogFetch().deliver()
    editReply.resolve()
    expect(await edited).toBe(true)
    host.mergeReplyGate = undefined
    expect(isFolderNoteProtectionActive(copyKey)).toBe(true)

    // Claimed before the cleanup commits: it still lists the delivered revision.
    const older = startCatalogFetch()
    expect(await clearDelivered([original])).toBe(true)
    expect(isFolderNoteProtectionActive(copyKey)).toBe(false)
    await older.deliver()

    expect(shown()).toEqual(['Y=y2'])
    expect(host.notes()).toEqual(['Y=y2'])
    expect(host.effects.reads).toBe(0)
    expect(deliveredSuppressionCountForTests()).toBe(0)
  })
})
