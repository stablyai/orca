import {
  diffCommentSendKey,
  isDeliveredNoteSuppressed
} from '@/components/notes/delivery/notes-send-in-flight'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearRuntimeCompatibilityCache } from '../../../runtime/rpc/compatibility/runtime-compatibility-cache'
import { clearRuntimeEnvironmentConnectionGenerations } from '../runtime-status/runtime-status-connection-generation'
import {
  compatibilityGate,
  folderWorkspacesApi,
  note,
  resetFolderNoteTestState,
  runtimeEnvironmentCall,
  setupFolderNotes
} from './folder-note-test-harness'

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

const ids = (entries: string[]) => entries.map((entry) => entry.split('=')[0])
const bodies = (entries: string[]) => entries.map((entry) => entry.split('=')[1])
const huge = () => note('H', 'h'.repeat(3 * 1024 * 1024))
const mergeHandoffs = () =>
  runtimeEnvironmentCall.mock.calls.filter(
    ([args]) => args.method === 'folderWorkspace.mergeDiffComments'
  ).length

describe('folder note recovery: a paired send after retirement', () => {
  it('never hands a merge to the host once the copy retired during the compatibility wait', async () => {
    const { host, add, failOnce, startCatalogFetch } = setupFolderNotes('paired', [note('X', 'v0')])
    await failOnce()
    // A catalog request already out; its answer will show the row recreated.
    const list = startCatalogFetch({
      ...host.row,
      createdAt: 8,
      diffComments: [note('Q', 'new row')]
    })
    await vi.waitFor(() =>
      expect(runtimeEnvironmentCall.mock.calls.map(([args]) => args.method)).toContain(
        'folderWorkspace.list'
      )
    )
    clearRuntimeCompatibilityCache()
    const compatibility = deferred()
    compatibilityGate.current = compatibility.promise
    const added = add('Y', 2)
    await new Promise((resolve) => setTimeout(resolve, 0))

    await list.deliver()
    compatibility.resolve()

    expect(await added).toBeNull()
    expect(mergeHandoffs()).toBe(0)
    expect(host.effects.merges).toBe(0)
  })
})

describe('folder note recovery: what a dependent action asked for', () => {
  it('does not take a provisional floor as proof that a note is gone', async () => {
    const { host, add, remove, clear, store } = setupFolderNotes('local', [note('Y', 'y')])
    const gate = deferred()
    host.ordinaryGate = gate.promise
    host.nextOrdinary = 'drop-ack'
    const addedX = add('X', 2)
    await vi.waitFor(() => expect(folderWorkspacesApi.update).toHaveBeenCalled())
    const xId = store.getState().folderWorkspaces[0].diffComments?.find((n) => n.body === 'X')?.id
    host.nextMerges = ['refuse']
    const removed = remove(xId ?? '')
    const cleared = clear()
    gate.resolve()

    expect(await addedX).toBeNull()
    await removed
    expect(await cleared).toBe(false)
    expect(bodies(host.notes())).toContain('X')
  })

  it('reports a repeated edit as not saved once the edit it rested on lost to a peer delete', async () => {
    const { host, edit, failOnce } = setupFolderNotes('local', [note('X', 'v0')])
    await failOnce()
    await vi.waitFor(() => expect(host.effects.reads).toBe(1))
    const gate = deferred()
    host.mergeGate = gate.promise
    const first = edit('X', 'v1')
    const repeated = edit('X', 'v1')
    host.peer(() => [])
    gate.resolve()

    expect(await first).toBe(false)
    expect(await repeated).toBe(false)
  })

  it('clears what was delivered when a peer already moved the other note out of that delivery', async () => {
    const { host, edit, clearDelivered, failOnce, startCatalogFetch } = setupFolderNotes('local', [
      note('X', 'v1'),
      note('Y', 'y', 2)
    ])
    await failOnce()
    await vi.waitFor(() => expect(host.effects.reads).toBe(1))
    const delivered = [note('X', 'v1'), note('Y', 'y', 2)]
    const gate = deferred()
    host.mergeGate = gate.promise
    host.nextMerges = ['refuse', 'ok']
    const edited = edit('X', 'v2')
    host.peer((notes) =>
      notes.map((entry) => (entry.id === 'X' ? { ...entry, body: 'v3' } : entry))
    )
    await startCatalogFetch().deliver()

    const cleared = clearDelivered(delivered)
    gate.resolve()

    expect(await edited).toBe(false)
    expect(await cleared).toBe(true)
    expect(host.notes()).toEqual(['X=v3'])
  })

  it('still refuses that clear when the delivered note genuinely rests on the failed edit', async () => {
    const { host, edit, clearDelivered, failOnce, startCatalogFetch } = setupFolderNotes('local', [
      note('X', 'v1'),
      note('Y', 'y', 2)
    ])
    await failOnce()
    await vi.waitFor(() => expect(host.effects.reads).toBe(1))
    const delivered = [note('X', 'v1'), note('Y', 'y', 2)]
    const gate = deferred()
    host.mergeGate = gate.promise
    host.nextMerges = ['refuse']
    const edited = edit('X', 'v2')
    await startCatalogFetch().deliver()

    const cleared = clearDelivered(delivered)
    gate.resolve()

    expect(await edited).toBe(false)
    expect(await cleared).toBe(false)
    expect(host.notes()).toEqual(['X=v1', 'Y=y'])
  })
})

describe('folder note recovery: confirmed position', () => {
  it('keeps a replayed add where the accepted host list already holds it', async () => {
    const { host, add, shown, startCatalogFetch } = setupFolderNotes('local', [huge()])
    host.nextOrdinary = 'drop-ack'
    const gate = deferred()
    host.mergeGate = gate.promise
    // One ordinary write carries A and B, lands, and loses its reply; B is then replayed.
    const added = [add('A', 2), add('B', 3)]
    await vi.waitFor(() => expect(host.requests.at(-1)?.mode).toBe('merge'))
    host.peer((notes) => [...notes, note('P', 'peer', 4)])
    await startCatalogFetch().deliver()
    gate.resolve()

    const [a, b] = await Promise.all(added)
    expect(a).toBeNull()
    expect(b).not.toBeNull()
    expect(bodies(host.notes()).slice(1)).toEqual(['A', 'B', 'peer'])
    await vi.waitFor(() => expect(ids(shown())).toEqual(ids(host.notes())))
  })
})

describe('protected delivered cleanup', () => {
  it('preserves a peer revision before the conditional removal reaches the host', async () => {
    const original = { ...note('cleanup-peer', 'same text'), updatedAt: 10 }
    const { host, clearDelivered, failOnce } = setupFolderNotes('local', [original])
    await failOnce()
    const gate = deferred()
    host.mergeGate = gate.promise
    const cleared = clearDelivered([original])
    await vi.waitFor(() => expect(host.requests.at(-1)?.mode).toBe('clear-delivered'))
    host.peer((notes) => notes.map((entry) => ({ ...entry, updatedAt: 11 })))
    gate.resolve()
    expect(await cleared).toBe(true)
    expect(host.row.diffComments).toEqual([{ ...original, updatedAt: 11 }])
  })

  it('keeps the exact delivered revision out of Send through repeated protected refusal', async () => {
    const original = { ...note('cleanup-refused', 'delivered'), updatedAt: 10 }
    const { host, owner, clearDelivered, failOnce, startCatalogFetch, edit } = setupFolderNotes(
      'local',
      [original]
    )
    await failOnce()
    host.nextMerges = ['refuse', 'refuse', 'ok']
    expect(isDeliveredNoteSuppressed(diffCommentSendKey(owner(), original))).toBe(false)
    expect(await clearDelivered([original])).toBe(false)
    await startCatalogFetch().deliver()
    expect(await clearDelivered([original])).toBe(false)
    expect(host.row.diffComments).toEqual([original])
    expect(host.effects.ordinary).toBe(0)
    expect(isDeliveredNoteSuppressed(diffCommentSendKey(owner(), original))).toBe(true)
    expect(await edit(original.id, 'edited')).toBe(true)
    const edited = host.row.diffComments?.[0]
    if (!edited) {
      throw new Error('Expected the edited revision')
    }
    expect(isDeliveredNoteSuppressed(diffCommentSendKey(owner(), edited))).toBe(false)
  })

  it.each([
    ['removed', true, true, ['cleanup-younger=edited']],
    ['peer re-added', true, false, ['cleanup-younger=peer']],
    ['already absent', true, false, []],
    ['lost reply', false, false, []]
  ] as const)(
    'settles the younger edit when cleanup %s',
    async (mode, clearedOk, editedOk, expected) => {
      const original = { ...note('cleanup-younger', 'delivered'), updatedAt: 10 }
      const { host, clearDelivered, failOnce, edit } = setupFolderNotes('local', [original])
      await failOnce()
      const reply = deferred()
      host.mergeReplyGate = reply.promise
      const changes = host.effects.merges
      if (mode === 'already absent') {
        host.peer(() => [])
      }
      if (mode === 'lost reply') {
        host.nextMerges = ['drop-ack']
      }
      const cleared = clearDelivered([original])
      if (mode === 'already absent') {
        await vi.waitFor(() => expect(host.requests.at(-1)?.mode).toBe('clear-delivered'))
      } else {
        await vi.waitFor(() => expect(host.effects.merges).toBe(changes + 1))
      }
      const edited = edit(original.id, 'edited')
      if (mode === 'peer re-added') {
        host.peer(() => [{ ...original, body: 'peer', updatedAt: 11 }])
      }
      reply.resolve()
      expect(await cleared).toBe(clearedOk)
      expect(await edited).toBe(editedOk)
      expect(host.notes()).toEqual(expected)
    }
  )

  it('does not send an ordinary update when an older paired host refuses protected cleanup', async () => {
    const original = note('cleanup-older', 'delivered')
    const { host, owner, clearDelivered, failOnce } = setupFolderNotes('paired-older', [original])
    await failOnce()
    expect(await clearDelivered([original])).toBe(false)
    expect(host.row.diffComments).toEqual([original])
    expect(host.effects.ordinary).toBe(0)
    expect(isDeliveredNoteSuppressed(diffCommentSendKey(owner(), original))).toBe(true)
  })
})
