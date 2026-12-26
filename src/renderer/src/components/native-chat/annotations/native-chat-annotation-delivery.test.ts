// @vitest-environment happy-dom
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  agentSessionSendBodyFingerprint,
  structuredAgentSessionSendBody
} from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'

let scope = ''
let scopeIndex = 0
const anchor = { messageId: 'reply', quote: 'Selected passage.', startOffset: 0 }

beforeEach(() => {
  scope = `annotation-delivery-${++scopeIndex}`
  localStorage.clear()
  vi.resetModules()
})
afterEach(() => vi.restoreAllMocks())

async function open() {
  const { getNativeChatAnnotationsStore, prepareNativeChatAnnotatedMessage } =
    await import('@/store/native-chat/annotations/native-chat-annotations-store')
  const { reconcileNativeChatAnnotationDeliveries, useNativeChatAnnotationDelivery } =
    await import('./use-native-chat-annotation-delivery')
  const { nativeChatAnnotationStorage } =
    await import('@/store/native-chat/annotations/native-chat-annotation-storage')
  const { restoreNativeChatAnnotationMessage } =
    await import('@/store/native-chat/annotations/native-chat-annotation-delivery')
  return {
    store: getNativeChatAnnotationsStore(scope),
    prepare: (text = '') => prepareNativeChatAnnotatedMessage(scope, text),
    restore: (messageId: string, text: string) =>
      restoreNativeChatAnnotationMessage(scope, messageId, text),
    reconcile: (
      submissions: AgentJournalSubmission[],
      cards: { messageId: string; state: 'waiting' | 'returned'; text?: string }[] = [],
      journalItems?: AgentJournalRenderItem[],
      hostSynced?: boolean
    ) =>
      reconcileNativeChatAnnotationDeliveries(scope, {
        submissions,
        cards,
        journalItems,
        hostSynced
      }),
    stored: nativeChatAnnotationStorage(scope),
    useDelivery: useNativeChatAnnotationDelivery
  }
}

function submission(
  dispatchState: AgentJournalSubmission['dispatchState'],
  fields: Partial<AgentJournalSubmission> = {}
): AgentJournalSubmission {
  return {
    clientMessageId: 'provider-send',
    fence: 1,
    payloadFingerprint: 'sent',
    dispatchState,
    providerItemId: null,
    reason: null,
    submittedAt: 1,
    resolvedAt: 2,
    queuedMessageId: 'queue-send',
    ...fields
  }
}

it('restores editable anchors and an unfinished editor when a queue returns after renderer reload', async () => {
  const first = await open()
  first.store.add(anchor, 'Saved comment.')
  first.store.setEditor({ anchor, comment: 'Unfinished comment.' })
  expect(first.prepare().reserve('queue-send')).toBe(true)
  expect(first.store.getSnapshot()).toEqual({ notes: [] })
  expect(first.stored.read().notes).toHaveLength(1)
  vi.resetModules()
  const reopened = await open()
  expect(reopened.store).not.toBe(first.store)
  expect(reopened.store.getSnapshot()).toEqual({ notes: [] })
  reopened.reconcile([], [{ messageId: 'queue-send', state: 'waiting' }])
  expect(reopened.prepare('New follow-up.').text).toBe('New follow-up.')
  reopened.reconcile([], [{ messageId: 'queue-send', state: 'returned' }])
  expect(reopened.store.getSnapshot().notes[0]).toMatchObject({
    ...anchor,
    comment: 'Saved comment.'
  })
  expect(reopened.store.getSnapshot().editor).toMatchObject({
    anchor,
    comment: 'Unfinished comment.'
  })
})

it('consumes captured revisions only after the queued handoff is accepted', async () => {
  const context = await open()
  context.store.add(anchor, 'Saved comment.')
  context.store.setEditor({ anchor, comment: 'Unfinished comment.' })
  context.prepare().reserve('queue-send')
  for (const state of ['pending', 'unknown'] as const) {
    context.reconcile([submission(state)])
    expect(context.stored.read().notes).toHaveLength(1)
    expect(context.stored.read().editor).toBeDefined()
  }
  context.reconcile([submission('accepted')])
  expect(context.stored.read()).toEqual({ notes: [] })
  vi.resetModules()
  expect((await open()).store.getSnapshot()).toEqual({ notes: [] })
})

it('preserves newer note and editor revisions written in another window before acceptance', async () => {
  const first = await open()
  const note = first.store.add(anchor, 'Before.')
  if (!note) {
    throw new Error('Missing note')
  }
  first.store.setEditor({ anchor, comment: 'Before editor.' })
  const captured = first.prepare()
  vi.resetModules()
  const other = await open()
  other.store.update(note.id, 'Newer note.')
  other.store.setEditor({ anchor, comment: 'Newer editor.' })
  captured.reserve('queue-send')
  first.reconcile([submission('accepted')])
  vi.resetModules()
  const reopened = await open()
  expect(reopened.store.getSnapshot().notes[0]?.comment).toBe('Newer note.')
  expect(reopened.store.getSnapshot().editor?.comment).toBe('Newer editor.')
})

it('restores annotations for a direct admission later rejected and retained as a returned card', async () => {
  const context = await open()
  context.store.add(anchor, 'Keep the editable anchor.')
  context.prepare().reserve('direct-send')
  context.reconcile(
    [
      submission('rejected', {
        clientMessageId: 'direct-send',
        queuedMessageId: undefined,
        keptAsQueuedMessageId: 'returned-card'
      })
    ],
    [{ messageId: 'returned-card', state: 'returned' }]
  )
  expect(context.store.getSnapshot().notes[0]?.comment).toBe('Keep the editable anchor.')
})

it('keeps notes visible with a persistence error if the delivery receipt cannot be saved', async () => {
  const context = await open()
  context.store.add(anchor, 'Durable comment.')
  const write = localStorage.setItem.bind(localStorage)
  const blocked = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
    if (key.includes(':delivery:')) {
      throw new Error('Receipt storage full')
    }
    write(key, value)
  })
  expect(context.prepare().reserve('queue-send')).toBe(false)
  expect(context.store.getSnapshot().notes).toHaveLength(1)
  expect(context.store.getSnapshot().persistenceError).toBe('Receipt storage full')
  blocked.mockRestore()
})

it('does not lose the anchor if accepted-send cleanup is retried after renderer reload', async () => {
  const context = await open()
  context.store.add(anchor, 'Durable comment.')
  context.prepare().reserve('queue-send')
  const write = localStorage.setItem.bind(localStorage)
  const blocked = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
    if (key.includes(':consumed-note:')) {
      throw new Error('Cleanup blocked')
    }
    write(key, value)
  })
  context.reconcile([submission('accepted')])
  expect(context.stored.read().notes).toHaveLength(1)
  expect(context.store.getSnapshot().persistenceError).toBe('Cleanup blocked')
  blocked.mockRestore()
  vi.resetModules()
  const reopened = await open()
  reopened.reconcile([submission('accepted')])
  expect(reopened.stored.read()).toEqual({ notes: [] })
})

it('tracks a returned card through retry and cleans it after the latest handoff succeeds', async () => {
  const context = await open()
  context.store.add(anchor, 'Retry this comment.')
  context.prepare().reserve('queue-send')
  const rejected = submission('rejected', { submittedAt: 1, resolvedAt: 2 })
  context.reconcile([rejected], [{ messageId: 'queue-send', state: 'returned' }])
  expect(context.store.getSnapshot().notes).toHaveLength(1)
  context.reconcile([rejected], [{ messageId: 'queue-send', state: 'waiting' }])
  expect(context.store.getSnapshot().notes).toHaveLength(0)
  const retry = submission('pending', {
    clientMessageId: 'retry-send',
    submittedAt: 3,
    resolvedAt: null
  })
  context.reconcile([rejected, retry])
  expect(context.stored.read().notes).toHaveLength(1)
  context.reconcile([rejected, { ...retry, dispatchState: 'accepted', resolvedAt: 4 }])
  expect(context.stored.read()).toEqual({ notes: [] })
})

it('replaces the restored serialized annotation rather than adding it twice on composer retry', async () => {
  const context = await open()
  const note = context.store.add(anchor, 'Original comment.')
  if (!note) {
    throw new Error('Missing note')
  }
  const sent = context.prepare('Original draft.')
  sent.reserve('direct-send')
  const restored = context.restore('direct-send', sent.text)
  context.store.update(note.id, 'Edited after failure.')
  expect(context.prepare(restored).text).toBe(
    'Original draft.\n\n> Selected passage.\n\nEdited after failure.'
  )
})

it('preserves pasted returned text after its annotations were accepted by another send', async () => {
  const context = await open()
  context.store.add(anchor, 'Original comment.')
  const returned = context.prepare('Original draft.')
  returned.reserve('first-send')
  returned.release('first-send')
  context.prepare('Another draft.').reserve('second-send')
  context.reconcile([
    submission('accepted', { clientMessageId: 'second-send', queuedMessageId: undefined })
  ])
  expect(context.store.getSnapshot().notes).toHaveLength(0)
  expect(context.prepare(returned.text).text).toBe(returned.text)
  context.store.add({ ...anchor, messageId: 'another-reply' }, 'Unrelated comment.')
  expect(context.prepare(returned.text).text).toBe(
    `${returned.text}\n\n> Selected passage.\n\nUnrelated comment.`
  )
})

it('removes an explicitly deleted final annotation from returned draft text after reload', async () => {
  const context = await open()
  const note = context.store.add(anchor, 'Remove this comment.')
  if (!note) {
    throw new Error('Missing note')
  }
  const returned = context.prepare('Original draft.')
  returned.reserve('first-send')
  const restored = context.restore('first-send', returned.text)
  expect(context.store.remove(note.id)).toBe(true)
  vi.resetModules()
  const reopened = await open()
  expect(reopened.store.getSnapshot().notes).toHaveLength(0)
  expect(reopened.prepare(restored).text).toBe('Original draft.')
})

it('preserves copied returned text in a fresh draft after explicit annotation deletion', async () => {
  const context = await open()
  const note = context.store.add(anchor, 'Copied comment.')
  if (!note) {
    throw new Error('Missing note')
  }
  const returned = context.prepare('Original draft.')
  returned.reserve('first-send')
  returned.release('first-send')
  context.store.remove(note.id)
  expect(context.prepare(returned.text).text).toBe(returned.text)
})

it('preserves full returned text if restoring its editable annotations cannot be saved', async () => {
  const context = await open()
  const note = context.store.add(anchor, 'Keep this comment.')
  if (!note) {
    throw new Error('Missing note')
  }
  const returned = context.prepare('Original draft.')
  returned.reserve('first-send')
  const write = localStorage.setItem.bind(localStorage)
  const blocked = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
    if (key.includes(':delivery:')) {
      throw new Error('Restoration blocked')
    }
    write(key, value)
  })
  expect(context.restore('first-send', returned.text)).toBe(returned.text)
  expect(context.stored.read().notes).toEqual([note])
  expect(context.store.getSnapshot().persistenceError).toBe('Restoration blocked')
  blocked.mockRestore()
})

it('preserves copied returned text when another send accepts its remaining annotations', async () => {
  const context = await open()
  const removed = context.store.add(anchor, 'Remove this comment.')
  context.store.add({ ...anchor, messageId: 'another-reply' }, 'Keep this comment.')
  if (!removed) {
    throw new Error('Missing note')
  }
  const returned = context.prepare('Original draft.')
  returned.reserve('first-send')
  returned.release('first-send')
  context.store.remove(removed.id)
  context.prepare('Another draft.').reserve('second-send')
  context.reconcile([
    submission('accepted', { clientMessageId: 'second-send', queuedMessageId: undefined })
  ])
  expect(context.prepare(returned.text).text).toBe(returned.text)
})

it('bounds failed cleanup attempts while mounted and retries after the user restores storage', async () => {
  const context = await open()
  context.store.add(anchor, 'Durable comment.')
  context.prepare().reserve('queue-send')
  const write = localStorage.setItem.bind(localStorage)
  let attempts = 0
  const blocked = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
    if (key.includes(':consumed-note:')) {
      attempts++
      throw new Error('Cleanup blocked')
    }
    write(key, value)
  })
  const state = { submissions: [submission('accepted')], cards: [] }
  const hook = renderHook(() => context.useDelivery(scope, state))
  expect(attempts).toBeGreaterThan(0)
  expect(attempts).toBeLessThanOrEqual(2)
  expect(context.store.getSnapshot().persistenceError).toBe('Cleanup blocked')
  blocked.mockRestore()
  act(() => {
    context.store.retryPersistence()
  })
  expect(context.stored.read()).toEqual({ notes: [] })
  expect(context.store.getSnapshot().persistenceError).toBeUndefined()
  hook.unmount()
})

it('releases an unissued renderer-only reservation on reload while keeping issued deliveries waiting', async () => {
  const first = await open()
  first.store.add(anchor, 'Unissued note.')
  const prepared = first.prepare('Waiting behind predecessor.')
  expect(prepared.reserve('unissued-send', { unissued: true })).toBe(true)
  expect(first.store.getSnapshot().notes).toEqual([])

  vi.resetModules()
  const reopened = await open()
  reopened.reconcile([], [])
  expect(reopened.store.getSnapshot().notes.map((n) => n.comment)).toEqual(['Unissued note.'])

  // Once marked issued, a reload still waits for host cards or submissions.
  const second = reopened.prepare('Issued send.')
  expect(second.reserve('issued-send', { unissued: true })).toBe(true)
  expect(second.markIssued('issued-send')).toBe(true)
  vi.resetModules()
  const afterIssuedReload = await open()
  afterIssuedReload.reconcile([], [])
  expect(afterIssuedReload.store.getSnapshot().notes).toEqual([])
})

it('preserves original annotations when a queued card edit removes the annotation block', async () => {
  const sessionId = 'queue-edit-session'
  const context = await open()
  context.store.add(anchor, 'Keep me if edited out.')
  const prepared = context.prepare('Original prompt.')
  const originalBody = structuredAgentSessionSendBody(prepared.text, [])
  const originalFp = agentSessionSendBodyFingerprint(sessionId, originalBody)
  expect(prepared.reserve('queue-send', { payloadFingerprint: originalFp })).toBe(true)
  expect(context.store.getSnapshot().notes).toEqual([])

  // Editing the waiting card to strip the annotation block keeps the reservation held while waiting,
  // preventing duplicate attachment if the card is edited back before settlement.
  context.reconcile(
    [],
    [{ messageId: 'queue-send', state: 'waiting', text: 'Edited prompt only.' }]
  )
  expect(context.store.getSnapshot().notes).toEqual([])
  expect(context.prepare('Second message.').text).toBe('Second message.')

  // Accepting the edited card with the new fingerprint and body must not consume original annotations.
  const editedBody = structuredAgentSessionSendBody('Edited prompt only.', [])
  const editedFp = agentSessionSendBodyFingerprint(sessionId, editedBody)
  const acceptedItem: AgentJournalRenderItem = {
    itemId: agentJournalSubmissionKey('provider-edited'),
    revision: 1,
    sequence: 10,
    observedAt: 10,
    body: editedBody
  }
  context.reconcile(
    [
      submission('accepted', {
        clientMessageId: 'provider-edited',
        queuedMessageId: 'queue-send',
        payloadFingerprint: editedFp
      })
    ],
    [],
    [acceptedItem]
  )
  expect(context.stored.read().notes.map((n) => n.comment)).toEqual(['Keep me if edited out.'])
  expect(context.store.getSnapshot().notes.map((n) => n.comment)).toEqual([
    'Keep me if edited out.'
  ])
})

it('consumes original annotations when a queued card edit keeps the annotation block intact', async () => {
  const sessionId = 'queue-edit-kept-session'
  const context = await open()
  context.store.add(anchor, 'Delivered after typo fix.')
  const prepared = context.prepare('Origina prompt.')
  const originalFp = agentSessionSendBodyFingerprint(
    sessionId,
    structuredAgentSessionSendBody(prepared.text, [])
  )
  expect(prepared.reserve('queue-send', { payloadFingerprint: originalFp })).toBe(true)

  const editedText = prepared.text.replace('Origina prompt.', 'Original prompt.')
  const editedBody = structuredAgentSessionSendBody(editedText, [])
  const editedFp = agentSessionSendBodyFingerprint(sessionId, editedBody)
  context.reconcile([], [{ messageId: 'queue-send', state: 'waiting', text: editedText }])
  expect(context.store.getSnapshot().notes).toEqual([])

  const acceptedItem: AgentJournalRenderItem = {
    itemId: agentJournalSubmissionKey('provider-kept'),
    revision: 1,
    sequence: 11,
    observedAt: 11,
    body: editedBody
  }
  context.reconcile(
    [
      submission('accepted', {
        clientMessageId: 'provider-kept',
        queuedMessageId: 'queue-send',
        payloadFingerprint: editedFp
      })
    ],
    [],
    [acceptedItem]
  )
  expect(context.stored.read().notes).toEqual([])
  expect(context.store.getSnapshot().notes).toEqual([])
})

it('prevents duplicate attachment when a waiting card removes and later restores its annotation block', async () => {
  const sessionId = 'queue-edit-restore-session'
  const context = await open()
  context.store.add(anchor, 'Single delivery only.')
  const prepared = context.prepare('Original prompt.')
  const originalBody = structuredAgentSessionSendBody(prepared.text, [])
  const originalFp = agentSessionSendBodyFingerprint(sessionId, originalBody)
  expect(prepared.reserve('queue-send', { payloadFingerprint: originalFp })).toBe(true)

  // Stripping while still waiting does not re-expose the revision for a second send.
  context.reconcile([], [{ messageId: 'queue-send', state: 'waiting', text: 'Stripped prompt.' }])
  expect(context.prepare('Another send.').hasAnnotations).toBe(false)

  // Restoring the annotation block on the waiting card and accepting consumes it once.
  context.reconcile([], [{ messageId: 'queue-send', state: 'waiting', text: prepared.text }])
  context.reconcile(
    [
      submission('accepted', {
        clientMessageId: 'provider-restored',
        queuedMessageId: 'queue-send',
        payloadFingerprint: originalFp
      })
    ],
    []
  )
  expect(context.stored.read().notes).toEqual([])
  expect(context.store.getSnapshot().notes).toEqual([])
})

it('tracks saved editor slot separately from visible editor and recovers queued editor on return', async () => {
  const first = await open()
  const secondAnchor = { messageId: 'reply-2', quote: 'Other passage.', startOffset: 0 }
  first.store.setEditor({ anchor, comment: 'Queued editor draft.' })
  expect(first.prepare('Queued prompt.').reserve('queue-send')).toBe(true)
  expect(first.store.getSnapshot().editor).toBeUndefined()

  // Annotating another passage while the queued send waits must not hit a false conflict.
  expect(first.store.setEditor({ anchor: secondAnchor, comment: 'New active draft.' })).toBe(true)
  expect(first.store.getSnapshot().persistenceError).toBeUndefined()
  expect(first.store.getSnapshot().editor?.comment).toBe('New active draft.')

  // Returning the queued send preserves the newer editor and recovers the queued draft as a note.
  first.reconcile([], [{ messageId: 'queue-send', state: 'returned' }])
  expect(first.store.getSnapshot().editor?.comment).toBe('New active draft.')
  expect(first.store.getSnapshot().notes.map((n) => n.comment)).toEqual(['Queued editor draft.'])

  vi.resetModules()
  const reopened = await open()
  expect(reopened.store.getSnapshot().editor?.comment).toBe('New active draft.')
  expect(reopened.store.getSnapshot().notes.map((n) => n.comment)).toEqual(['Queued editor draft.'])

  // Retrying and accepting the returned card consumes the recovered note cleanly.
  reopened.reconcile([], [{ messageId: 'queue-send', state: 'waiting' }])
  reopened.reconcile([submission('accepted')])
  expect(reopened.store.getSnapshot().notes).toEqual([])
  expect(reopened.store.getSnapshot().editor?.comment).toBe('New active draft.')
})

it('settles an accepted delivery cleanly even when an unrelated pending edit conflicts', async () => {
  const first = await open()
  const noteA = first.store.add(anchor, 'Note A for delivery')
  const noteB = first.store.add(
    { messageId: 'reply-b', quote: 'Passage B', startOffset: 0 },
    'Note B initial'
  )
  if (!noteA || !noteB) {
    throw new Error('Missing notes')
  }
  expect(
    first.store.reserve({
      messageId: 'send-a',
      notes: [noteA],
      annotationText: '> Selected passage.\n\nNote A for delivery'
    })
  ).toBe(true)

  // Fail a local edit to unrelated Note B, then advance Note B from another window.
  const blocked = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
    throw new Error('Temporary full')
  })
  first.store.update(noteB.id, 'Conflicting local edit B')
  blocked.mockRestore()

  vi.resetModules()
  const other = await open()
  other.store.update(noteB.id, 'Other window edit B')

  // Accepting send-a must consume A and retire send-a receipt while keeping B's conflict visible.
  first.reconcile([
    submission('accepted', { clientMessageId: 'send-a', queuedMessageId: undefined })
  ])
  expect(first.store.getSnapshot().persistenceError).toBe(
    'Saved annotations changed in another window.'
  )
  expect(first.store.getSnapshot().notes.map((n) => n.comment)).toEqual([
    'Conflicting local edit B'
  ])
  const deliveryKeys = Array.from({ length: localStorage.length }, (_, i) =>
    localStorage.key(i)
  ).filter((key) => key?.includes(':delivery:'))
  expect(deliveryKeys).toEqual([])

  vi.resetModules()
  const reloaded = await open()
  expect(reloaded.store.getSnapshot().notes.map((n) => n.comment)).toEqual(['Other window edit B'])
})

it('refuses issuance after another read quarantines a receipt but keeps admission idempotent', async () => {
  const context = await open()
  context.store.add(anchor, 'Keep me.')
  const prepared = context.prepare('Prompt')
  expect(prepared.reserve('corrupt-send', { unissued: true })).toBe(true)
  const deliveryKey = Array.from({ length: localStorage.length }, (_, i) =>
    localStorage.key(i)
  ).find((key) => key?.endsWith(':delivery:corrupt-send'))
  expect(deliveryKey).toBeDefined()
  localStorage.setItem(deliveryKey!, '{unreadable')

  expect(prepared.markIssued('corrupt-send')).toBe(false)
  expect(context.store.getSnapshot().persistenceError).toBe('Saved annotations could not be read.')
  expect(prepared.markIssued('corrupt-send')).toBe(false)
  expect(prepared.markAdmitted('corrupt-send')).toBe(true)
})

it('surfaces prior-boot attempted deliveries for explicit restore after host sync without silent double-send', async () => {
  const first = await open()
  first.store.add(anchor, 'Attempted before reload.')
  const prepared = first.prepare('Prompt')
  expect(prepared.reserve('attempted-send', { unissued: true })).toBe(true)
  expect(prepared.markIssued('attempted-send')).toBe(true)

  // Reload before host confirms admission.
  vi.resetModules()
  const reopened = await open()
  // Before host sync completes, keep waiting without surfacing unconfirmed warning.
  reopened.reconcile([], [], undefined, false)
  expect(reopened.store.getSnapshot().notes).toEqual([])
  expect(reopened.store.getSnapshot().hasUnconfirmedDelivery).toBeUndefined()

  // Once host sync completes with no card or submission, offer explicit restore without auto-attaching.
  reopened.reconcile([], [], undefined, true)
  expect(reopened.store.getSnapshot().notes).toEqual([])
  expect(reopened.store.getSnapshot().hasUnconfirmedDelivery).toBe(true)

  expect(await reopened.store.restoreUnconfirmedDeliveries(async () => false)).toBe(false)
  expect(reopened.prepare('Another message').text).toBe('Another message')
  expect(
    await reopened.store.restoreUnconfirmedDeliveries(async (id) => id === 'attempted-send')
  ).toBe(true)
  expect(reopened.store.getSnapshot().hasUnconfirmedDelivery).toBeUndefined()
  expect(reopened.store.getSnapshot().notes.map((n) => n.comment)).toEqual([
    'Attempted before reload.'
  ])

  // Once admitted by host, a reload waits for host settlement without flagging unconfirmed.
  const second = reopened.prepare('Admitted prompt')
  expect(second.reserve('admitted-send', { unissued: true })).toBe(true)
  expect(second.markIssued('admitted-send')).toBe(true)
  expect(second.markAdmitted('admitted-send')).toBe(true)
  vi.resetModules()
  const afterAdmitted = await open()
  afterAdmitted.reconcile([], [], undefined, true)
  expect(afterAdmitted.store.getSnapshot().notes).toEqual([])
  expect(afterAdmitted.store.getSnapshot().hasUnconfirmedDelivery).toBeUndefined()
})

it('surfaces stale cross-tab unissued deliveries only for explicit restore after host sync', async () => {
  const now = 1_000_000
  vi.spyOn(Date, 'now').mockReturnValue(now)
  const first = await open()
  first.store.add(anchor, 'Other tab unissued.')
  expect(first.prepare('Prompt').reserve('other-tab-send', { unissued: true })).toBe(true)

  // Reopen in a brand-new tab (different sessionStorage tabId).
  sessionStorage.clear()
  vi.resetModules()
  const otherTab = await open()
  otherTab.reconcile([], [], undefined, true)
  expect(otherTab.store.getSnapshot().notes).toEqual([])
  expect(otherTab.store.getSnapshot().hasUnconfirmedDelivery).toBeUndefined()

  // Once stale threshold elapses with no host record, allow explicit restore without auto-releasing.
  vi.spyOn(Date, 'now').mockReturnValue(now + 61_000)
  otherTab.reconcile([], [], undefined, true)
  expect(otherTab.store.getSnapshot().notes).toEqual([])
  expect(otherTab.store.getSnapshot().hasUnconfirmedDelivery).toBe(true)
  expect(
    await otherTab.store.restoreUnconfirmedDeliveries(async (id) => id === 'other-tab-send')
  ).toBe(true)
  expect(otherTab.store.getSnapshot().notes.map((n) => n.comment)).toEqual(['Other tab unissued.'])
  expect(first.store.markDeliveryIssued('other-tab-send')).toBe(false)
})

it('keeps notes reserved when admission wins during restore and consumes them on late acceptance', async () => {
  const first = await open()
  first.store.add(anchor, 'Send once.')
  const send = first.prepare('Original')
  send.reserve('queue-send', { unissued: true })
  send.markIssued('queue-send')
  vi.resetModules()
  const reopened = await open()
  reopened.reconcile([], [], undefined, true)
  const result = reopened.store.restoreUnconfirmedDeliveries(async () => {
    reopened.reconcile([], [{ messageId: 'queue-send', state: 'waiting' }])
    return false
  })
  expect(reopened.prepare('Before').text).toBe('Before')
  expect(await result).toBe(false)
  expect(reopened.prepare('After').text).toBe('After')
  reopened.reconcile([submission('accepted')])
  expect(reopened.stored.read().notes).toEqual([])
})

it('rejects a second composer that captured the same revision before the first reservation', async () => {
  const first = await open()
  first.store.add(anchor, 'Single delivery')
  vi.resetModules()
  const second = await open()
  const stale = second.prepare()
  expect(first.prepare().reserve('first')).toBe(true)
  expect(stale.reserve('second')).toBe(false)
  expect(second.store.getSnapshot().notes).toEqual([])
  first.reconcile([submission('accepted', { clientMessageId: 'first' })])
  expect(stale.reserve('third')).toBe(false)
})

it.each([true, false])(
  'recovers an editor once after a failed receipt write, existing note %s',
  async (existing) => {
    const context = await open()
    const original = existing ? context.store.add(anchor, 'Before') : null
    context.store.setEditor({ anchor, id: original?.id, comment: 'Return me' })
    const prepared = context.prepare()
    expect(prepared.reserve('send')).toBe(true)
    context.store.setEditor({ anchor, comment: 'New draft' })
    const write = localStorage.setItem.bind(localStorage)
    const block = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key.endsWith(':delivery:send')) {
        throw new Error('Full')
      }
      write(key, value)
    })
    expect(prepared.release('send')).toBe(false)
    block.mockRestore()
    vi.resetModules()
    const restarted = await open()
    expect(restarted.store.settleDelivery('send', 'returned')).toBe(true)
    expect(restarted.store.getSnapshot().notes.map((n) => n.comment)).toEqual(['Return me'])
    expect(restarted.store.getSnapshot().editor?.comment).toBe('New draft')
  }
)
