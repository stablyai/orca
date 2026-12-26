import { expect, it, vi } from 'vitest'
import { createInMemoryAsyncStorage } from '../../../../test-support/in-memory-async-storage'
import { workspaceScopedKey } from '../../../../mobile-web-shell/page-storage/page-storage-keys'

const scope = 'h\0w\0tab'
const mainKey = workspaceScopedKey('orca:terminalDrafts:', 'h', 'w')

async function boot(store: ReturnType<typeof createInMemoryAsyncStorage>) {
  vi.resetModules()
  vi.doMock('@react-native-async-storage/async-storage', () => ({ default: store }))
  const drafts = await import('../drafts/mobile-native-chat-draft-store')
  const inputs = await import('../drafts/mobile-native-chat-draft-inputs')
  const notes = await import('./mobile-native-chat-draft-annotations')
  const sends = await import('../delivery/mobile-native-chat-in-flight-sends')
  const offline = await import('../delivery/mobile-native-chat-offline-sends')
  const persistence = await import('../drafts/mobile-native-chat-draft-persistence')
  const loaded = persistence.loadMobileNativeChatDrafts('h', 'w')
  return {
    drafts,
    persistence,
    inputs,
    notes,
    sends,
    offline,
    loaded,
    flush: () => persistence.flushMobileNativeChatDraftSave(scope),
    read: (key = scope) => inputs.readMobileNativeChatDraftInputs(key).annotations,
    add: (key: string, comment: string) =>
      notes.addMobileNativeChatDraftAnnotation(key, { quote: 'excerpt', comment, now: 100 })!
  }
}

it('merges a late read by id without undoing edits, deletions or a clear before restart', async () => {
  const store = createInMemoryAsyncStorage()
  const cleared = 'h\0w\0cleared'
  const first = await boot(store)
  await first.loaded
  const a = first.add(scope, 'A')
  const edited = first.add(scope, 'original')
  const deleted = first.add(scope, 'discard')
  first.add(cleared, 'discard all')
  await first.flush()

  const started = Promise.withResolvers<void>()
  const pending = Promise.withResolvers<void>()
  const live = await boot({
    ...store,
    getItem: async (key) => {
      const result = await store.getItem(key)
      if (key !== mainKey) {
        started.resolve()
        await pending.promise
      }
      return result
    }
  })
  await started.promise
  const b = live.add(scope, 'B')
  live.notes.restoreMobileNativeChatDraftAnnotations(scope, [edited, deleted])
  live.notes.updateMobileNativeChatDraftAnnotationItem(scope, edited.id, 'changed', 101)
  live.notes.removeMobileNativeChatDraftAnnotationItem(scope, deleted.id)
  live.notes.clearMobileNativeChatDraftAnnotations(cleared)
  const afterClear = live.add(cleared, 'after clear')
  pending.resolve()
  await live.loaded
  await live.flush()
  const restarted = await boot(store)
  await restarted.loaded
  for (const session of [live, restarted]) {
    expect(session.read()).toEqual([a, { ...edited, comment: 'changed', updatedAt: 101 }, b])
    expect(session.read(cleared)).toEqual([afterClear])
  }
})

it('gives older readers only the original prose while retaining the full unconfirmed send', async () => {
  const store = createInMemoryAsyncStorage()
  const first = await boot(store)
  await first.loaded
  const note = first.add(scope, 'private note')
  const body = 'intro\n\n> excerpt\n\nprivate note'
  const key = first.sends.beginMobileNativeChatInFlightSend(
    {
      draftKey: scope,
      draftDestination: first.inputs.mobileNativeChatDraftDestination(scope),
      draftEditGeneration: 0,
      pendingKey: null,
      normalizedText: body,
      boundary: { afterMessageId: null, afterMessageTimestamp: null },
      sentAt: 100
    },
    'structured',
    body,
    { intent: { annotations: { composerText: 'intro', items: [note] } } }
  )!
  await first.flush()
  expect(JSON.parse((await store.getItem(mainKey))!)).toMatchObject({
    chatDrafts: { tab: { inFlight: [{ text: 'intro' }] } }
  })
  const restored = await boot(store)
  await restored.loaded
  expect(restored.sends.readMobileNativeChatInFlightSend(key)?.send).toMatchObject({
    text: body,
    normalizedText: body,
    omitFromHistory: true,
    annotations: [note]
  })
  restored.drafts.returnMobileNativeChatInFlightSend(key)
  expect(restored.drafts.readMobileNativeChatDraftText(scope)).toBe('intro')
  expect(restored.read()).toEqual([note])
})

it('keeps a recovered private body out of legacy drafts and queues across another restart', async () => {
  const store = createInMemoryAsyncStorage()
  const first = await boot(store)
  await first.loaded
  const body = '> private excerpt\n\ncomment'
  first.drafts.setMobileNativeChatDraftText(scope, body, 'set', null, true)
  first.offline.queueMobileNativeChatOfflineSend(scope, {
    text: body,
    omitFromHistory: true,
    skills: [],
    skillOrigin: null,
    images: [],
    files: []
  })
  await first.flush()
  const raw = JSON.parse((await store.getItem(mainKey))!)
  expect(raw.chatDrafts.tab.text).toBe('')
  expect(raw.chatDrafts.tab.queued[0]).not.toHaveProperty('text')
  const restored = await boot(store)
  await restored.loaded
  expect(restored.drafts.readMobileNativeChatDraftText(scope)).toBe(body)
  expect(restored.drafts.privateDraft(scope)).toBe(true)
  expect(restored.offline.readMobileNativeChatOfflineSends(scope)).toMatchObject([
    { text: body, omitFromHistory: true, paused: 'closed' }
  ])
})

const annotationKey = workspaceScopedKey('orca:chatAnnotations:v1:', 'h', 'w')
const legacyNote = { id: 'old', quote: 'excerpt', comment: 'private', createdAt: 1, updatedAt: 1 }
const legacySend = {
  id: 'reused',
  kind: 'structured' as const,
  sessionId: 'session',
  text: 'intro\n\n> excerpt\n\nprivate',
  normalizedText: 'intro\n\n> excerpt\n\nprivate'
}

async function seedLegacySend() {
  const store = createInMemoryAsyncStorage()
  await store.setItem(
    mainKey,
    JSON.stringify({ chatDrafts: { tab: { text: '', inFlight: [legacySend] } } })
  )
  await store.setItem(
    annotationKey,
    JSON.stringify({
      v: 1,
      tabs: {
        tab: {
          annotations: [],
          inFlight: [{ id: 'reused', composerText: 'intro', annotations: [legacyNote] }]
        }
      }
    })
  )
  return store
}

it('does not expose a restored hold until the annotation read succeeds, including after a refusal', async () => {
  const store = await seedLegacySend()
  let refused = true
  const session = await boot({
    ...store,
    getItem: async (key) => {
      if (refused && key === annotationKey) {
        throw new Error('storage not ready')
      }
      return store.getItem(key)
    }
  })
  const claim = () => session.sends.claimMobileNativeChatInFlightSends((owner) => owner === scope)
  await session.loaded
  expect(claim()).toEqual([])
  refused = false
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60000)
  try {
    const { loadMobileNativeChatDrafts } =
      await import('../drafts/mobile-native-chat-draft-persistence')
    await loadMobileNativeChatDrafts('h', 'w')
    const [held] = claim()
    session.drafts.returnMobileNativeChatInFlightSend(held.key)
    expect(session.drafts.readMobileNativeChatDraftText(scope)).toBe('intro')
    expect(session.read()).toEqual([legacyNote])
  } finally {
    now.mockRestore()
  }
})

it('keeps a legacy send bound to its original body when cleared while loading and reopened', async () => {
  const store = await seedLegacySend()
  const pending = Promise.withResolvers<void>()
  const live = await boot({
    ...store,
    getItem: async (key) => {
      if (key === annotationKey) {
        await pending.promise
      }
      return store.getItem(key)
    }
  })
  live.notes.clearMobileNativeChatDraftAnnotations(scope)
  const added = live.add(scope, 'new')
  pending.resolve()
  await live.loaded
  await live.flush()
  const restored = await boot(store)
  await restored.loaded
  const [held] = restored.sends.claimMobileNativeChatInFlightSends((owner) => owner === scope)
  const records = await import('./mobile-native-chat-in-flight-annotations')
  expect(records.readInFlightSendAnnotations(scope, { ...held, text: 'intro' })).toBeNull()
  restored.drafts.returnMobileNativeChatInFlightSend(held.key)
  expect(restored.drafts.readMobileNativeChatDraftText(scope)).toBe('intro')
  expect(restored.read()).toEqual([added])
})

it('discards only late legacy metadata matching the settled send and its original body', async () => {
  vi.resetModules()
  const records = await import('./mobile-native-chat-in-flight-annotations')
  const legacy = { id: legacySend.id, composerText: 'intro', annotations: [legacyNote] }
  records.settleInFlightSendAnnotations(scope, legacySend)
  records.hydrateSavedMobileNativeChatInFlightAnnotations(scope, [legacy])
  expect(records.readInFlightSendAnnotations(scope, legacySend)).toBeNull()
  const different = { ...legacy, composerText: 'different' }
  records.hydrateSavedMobileNativeChatInFlightAnnotations(scope, [different])
  expect(
    records.readInFlightSendAnnotations(scope, {
      ...legacySend,
      sessionId: 'another',
      text: 'different\n\n> excerpt\n\nprivate'
    })
  ).toEqual({ composerText: 'different', annotations: [legacyNote] })
})

it('detects long legacy quote blocks only when followed by a comment, honoring explicit provenance', async () => {
  const { parseSavedDrafts } = await import('../drafts/mobile-native-chat-saved-drafts')
  const block = '> quote\n'.repeat(16000)
  const text = block + '\ncomment'
  const drafts = parseSavedDrafts({
    chatDrafts: {
      plain: { text: block },
      legacy: { text },
      explicit: { text, omitFromHistory: false },
      private: { text: block, omitFromHistory: true },
      interrupted: { text: '> a\nordinary\n\ncomment' }
    }
  })
  expect([...drafts.values()].map((draft) => draft.omitFromHistory)).toEqual([
    undefined,
    true,
    false,
    true,
    undefined
  ])
})
it('keeps an unconfirmed mid-turn batch out of later sends and pauses it for explicit retry', async () => {
  const store = createInMemoryAsyncStorage()
  const live = await boot(store)
  await live.loaded
  const note = live.add(scope, 'private')
  const key = live.sends.beginMobileNativeChatInFlightSend(
    {
      draftKey: scope,
      draftDestination: live.inputs.mobileNativeChatDraftDestination(scope),
      draftEditGeneration: 0,
      pendingKey: scope + '\0session',
      queuedDuringWorkingEpoch: 1,
      normalizedText: legacySend.text,
      boundary: { afterMessageId: null, afterMessageTimestamp: null },
      sentAt: 1
    },
    'terminal',
    legacySend.text,
    { intent: { annotations: { composerText: 'intro', items: [note] } } }
  )!
  const newer = live.add(scope, 'later')
  live.sends.holdSubmittedAnnotations(key)
  expect(live.read()).toEqual([newer])
  await live.flush()
  const restored = await boot(store)
  await restored.loaded
  restored.drafts.pauseUnconfirmedAnnotationBatch(key)
  restored.drafts.pauseUnconfirmedAnnotationBatch(key)
  expect(restored.read()).toEqual([newer])
  expect(restored.offline.readMobileNativeChatOfflineSends(scope)).toMatchObject([
    { text: 'intro\n\n> excerpt\n\nprivate', paused: 'failed', omitFromHistory: true }
  ])
  expect(restored.sends.readMobileNativeChatInFlightSend(key)).toBeNull()
})

const tab = {
  type: 'agent-session',
  title: '',
  agent: 'codex',
  sessionId: 'session',
  isActive: true
} as const

it('moves an unconfirmed batch and keeps merged private text out of legacy history on reopen', async () => {
  const store = await seedLegacySend()
  const live = await boot(store)
  await live.loaded
  const next = 'h\0w\0next'
  live.persistence.recordMobileNativeChatTabSessions('h', 'w', [
    { ...tab, id: 'tab' },
    { ...tab, id: 'next' }
  ])
  live.add(scope, 'unsent')
  live.drafts.setMobileNativeChatDraftText(scope, 'private', 'set', null, true)
  live.drafts.setMobileNativeChatDraftText(next, 'newer')
  live.drafts.pruneMobileNativeChatTabDrafts('h', 'w', [{ ...tab, id: 'next' }], [])
  await live.flush()
  expect(JSON.parse((await store.getItem(mainKey))!).chatDrafts.next.text).toBe('')
  expect(live.read(next).map((n) => n.comment)).toEqual(['unsent'])
  const restarted = await boot(store)
  await restarted.loaded
  const [send] = restarted.sends.claimMobileNativeChatInFlightSends((owner) => owner === next)
  restarted.drafts.returnMobileNativeChatInFlightSend(send.key)
  expect(restarted.drafts.readMobileNativeChatDraftText(next)).toBe('newer\n\nprivate\n\nintro')
  expect(restarted.read(next).map((n) => n.comment)).toEqual(['private', 'unsent'])
})

it('restores an annotation-only tab after the listing arrives before its saved row', async () => {
  const store = createInMemoryAsyncStorage()
  const first = await boot(store)
  await first.loaded
  first.persistence.recordMobileNativeChatTabSessions('h', 'w', [{ ...tab, id: 'tab' }])
  first.add(scope, 'saved')
  await first.flush()
  const pending = Promise.withResolvers<void>()
  const live = await boot({
    ...store,
    getItem: async (key) => {
      if (key === annotationKey) {
        await pending.promise
      }
      return store.getItem(key)
    }
  })
  const next = { ...tab, id: 'next' }
  live.persistence.recordMobileNativeChatTabSessions('h', 'w', [next])
  live.drafts.pruneMobileNativeChatTabDrafts('h', 'w', [next], [])
  live.add('h\0w\0next', 'new')
  pending.resolve()
  await live.loaded
  await live.flush()
  const restarted = await boot(store)
  await restarted.loaded
  expect(restarted.read('h\0w\0next').map((n) => n.comment)).toEqual(['saved', 'new'])
  expect(restarted.read()).toEqual([])
})
