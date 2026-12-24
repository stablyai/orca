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
