import { expect, it, vi } from 'vitest'
import { createInMemoryAsyncStorage } from '../../../../test-support/in-memory-async-storage'
import {
  mobileNativeChatAnnotationsDeviceKey,
  chatRecoveryDeviceKey
} from '../../../../drafts/chat-annotation-key'
import { durableDraftRowKey } from '../../../../drafts/durable-draft-rows'
import type { PageDeviceStore } from '../../../../mobile-web-shell/bridge/page-storage/page-device-store'

const scope = 'h\0w\0tab'
const main = durableDraftRowKey('chat', 'w', '')
const annotations = mobileNativeChatAnnotationsDeviceKey('h', 'w')
const text = 'intro\n\n> excerpt\n\ncomment'

function storage() {
  const rows = new Map<string, string>()
  const legacy = createInMemoryAsyncStorage()
  const refused = new Set<string>()
  const pageStorage = {
    ...legacy,
    setItem: async (key: string, value: string) => {
      if (refused.has(key)) {
        throw new Error('storage unavailable')
      }
      await legacy.setItem(key, value)
    },
    removeItem: async (key: string) => {
      if (!refused.has(key)) {
        await legacy.removeItem(key)
      }
    }
  }
  const device: PageDeviceStore = {
    available: () => true,
    scopedAnnotations: true,
    allowsChatRecovery: () => true,
    read: async (_, keys) => ({ status: 'ok', values: keys.map((key) => rows.get(key) ?? null) }),
    write: async (_, ops) => {
      if (ops.some((op) => refused.has(op.key))) {
        return { written: false, refusal: 'unavailable' }
      }
      for (const { key, value } of ops) {
        if (value === null) {
          rows.delete(key)
        } else {
          rows.set(key, value)
        }
      }
      return { written: true }
    }
  }
  async function boot(useDevice = true) {
    vi.resetModules()
    vi.doMock('@react-native-async-storage/async-storage', () => ({ default: pageStorage }))
    const page = await import('../../../../mobile-web-shell/bridge/page-storage/page-device-store')
    page.publishPageDeviceStore(useDevice ? device : null)
    const drafts = await import('../drafts/mobile-native-chat-draft-store')
    const inputs = await import('../drafts/mobile-native-chat-draft-inputs')
    const notes = await import('./mobile-native-chat-draft-annotations')
    const sends = await import('../delivery/mobile-native-chat-in-flight-sends')
    const queue = await import('../delivery/mobile-native-chat-offline-sends')
    const recovery = await import('../drafts/mobile-native-chat-recovery-row')
    const persistence = await import('../drafts/mobile-native-chat-draft-persistence')
    await persistence.loadMobileNativeChatDrafts('h', 'w')
    return {
      notes,
      drafts,
      sends,
      queue,
      failed: () => recovery.chatSaveFailed(scope),
      read: () => inputs.readMobileNativeChatDraftInputs(scope).annotations,
      add: (comment = 'comment') =>
        notes.addMobileNativeChatDraftAnnotation(scope, { quote: 'excerpt', comment })!,
      flush: () => persistence.flushMobileNativeChatDraftSave(scope),
      begin: () =>
        sends.beginMobileNativeChatInFlightSend(
          {
            draftKey: scope,
            draftDestination: inputs.mobileNativeChatDraftDestination(scope),
            draftEditGeneration: 0,
            normalizedText: text,
            pendingKey: scope + '\0session',
            boundary: { afterMessageId: null, afterMessageTimestamp: null },
            sentAt: 1
          },
          'structured',
          text,
          {
            clientMessageId: 'original',
            intent: {
              annotations: {
                composerText: 'intro',
                items: inputs.readMobileNativeChatDraftInputs(scope).annotations
              }
            }
          }
        )!,
      enqueue: (body = text) => {
        queue.queueMobileNativeChatOfflineSend(scope, {
          text: body,
          submittedNotes: inputs
            .readMobileNativeChatDraftInputs(scope)
            .annotations.map(({ id, updatedAt }) => ({ id, updatedAt })),
          omitFromHistory: true,
          skills: [],
          images: [],
          files: [],
          skillOrigin: null
        })
        notes.consumeMobileNativeChatDraftAnnotations(
          scope,
          inputs.readMobileNativeChatDraftInputs(scope).annotations
        )
      }
    }
  }
  return { rows, refused, boot, legacy }
}

const legacyMain = 'orca:terminalDrafts:h:w'
const legacyNotes = 'orca:chatAnnotations:v1:h:w'

it.each([main, annotations, legacyMain, legacyNotes])(
  'recovers just one editable submission after a refused write to %s',
  async (key) => {
    const store = storage()
    const useDevice = key === main || key === annotations
    const app = await store.boot(useDevice)
    const note = app.add()
    await app.flush()
    store.refused.add(key)
    const send = app.begin()
    await app.flush()
    store.refused.clear()
    const restored = await store.boot(useDevice)
    expect(restored.read()).toEqual([])
    expect(restored.sends.readMobileNativeChatInFlightSend(send)?.send).toMatchObject({
      text,
      clientMessageId: 'original',
      composerText: 'intro',
      annotations: [note],
      omitFromHistory: true
    })
    restored.drafts.returnMobileNativeChatInFlightSend(send)
    expect(restored.drafts.readMobileNativeChatDraftText(scope)).toBe('intro')
    expect(restored.read()).toEqual([note])
    restored.drafts.setMobileNativeChatDraftText(scope, '')
    const retry = restored.begin()
    await restored.flush()
    store.refused.add(key)
    restored.sends.settleMobileNativeChatInFlightSend(retry, 'sent')
    await restored.flush()
    store.refused.clear()
    const final = await store.boot(useDevice)
    expect(final.sends.claimMobileNativeChatInFlightSends(() => true)).toEqual([])
    expect(final.read()).toEqual([])
    expect(store.rows.size).toBe(0)
  }
)

it.each([main, annotations, legacyMain, legacyNotes])(
  'transfers notes to the offline queue once across a refused write to %s',
  async (key) => {
    const store = storage()
    const useDevice = key === main || key === annotations
    const app = await store.boot(useDevice)
    app.add()
    await app.flush()
    store.refused.add(key)
    app.enqueue()
    await app.flush()
    store.refused.clear()
    const restored = await store.boot(useDevice)
    expect(restored.read()).toEqual([])
    const [queued] = restored.queue.readMobileNativeChatOfflineSends(scope)
    expect(queued).toMatchObject({ text, paused: 'closed', omitFromHistory: true })
    expect(restored.queue.beginMobileNativeChatOfflineSend(scope, queued.id, false)).toBeUndefined()
    expect(restored.queue.beginMobileNativeChatOfflineSend(scope, queued.id, true)?.text).toBe(text)
    store.refused.add(key)
    restored.queue.settleMobileNativeChatOfflineSend(scope, queued.id, true)
    await restored.flush()
    store.refused.clear()
    const final = await store.boot(useDevice)
    expect(final.queue.readMobileNativeChatOfflineSends(scope)).toEqual([])
    expect(final.read()).toEqual([])
  }
)

it('retains the full pending list and queue at the legacy row limit, then clears both', async () => {
  const store = storage()
  const first = await store.boot(false)
  const comments = ['a'.repeat(8100), 'b'.repeat(8100), 'last']
  for (const comment of comments) {
    first.add(comment)
  }
  await first.flush()
  const second = await store.boot(false)
  expect(second.read().map((note) => note.comment.length)).toEqual([8100, 8100, 4])
  const batch = comments.map((comment) => '> excerpt\n\n' + comment).join('\n\n') + 'x'.repeat(300)
  second.enqueue(batch)
  await second.flush()
  const third = await store.boot(false)
  expect(third.read()).toEqual([])
  const [queued] = third.queue.readMobileNativeChatOfflineSends(scope)
  expect(queued?.text.length).toBe(batch.length)
  third.queue.settleMobileNativeChatOfflineSend(scope, queued.id, true)
  await third.flush()
  const last = await store.boot(false)
  expect(last.read()).toEqual([])
  expect(last.queue.readMobileNativeChatOfflineSends(scope)).toEqual([])
})

it('reports a refusal of both copies and retries without a second edit or send', async () => {
  const store = storage()
  const app = await store.boot()
  store.refused.add(annotations)
  store.refused.add(chatRecoveryDeviceKey('h', 'w', 'annotations'))
  const note = app.add()
  await app.flush()
  expect(app.failed()).toBe(true)
  expect(app.read()).toEqual([note])
  store.refused.clear()
  await app.flush()
  expect(app.failed()).toBe(false)
  const restored = await store.boot()
  expect(restored.read()).toEqual([note])
  store.refused.add(annotations)
  restored.notes.clearMobileNativeChatDraftAnnotations(scope)
  await restored.flush()
  store.refused.clear()
  expect((await store.boot()).read()).toEqual([])
  expect(store.rows.size).toBe(0)
})

it('does not apply a failed queue write over a replacement from an older client', async () => {
  const store = storage()
  const app = await store.boot(false)
  store.refused.add(legacyMain)
  app.enqueue()
  await app.flush()
  store.refused.clear()
  await store.legacy.setItem(
    legacyMain,
    JSON.stringify({ chatDrafts: { tab: { text: 'later on old client' } } })
  )
  const restored = await store.boot(false)
  expect(restored.drafts.readMobileNativeChatDraftText(scope)).toBe('later on old client')
  expect(restored.queue.readMobileNativeChatOfflineSends(scope)).toEqual([])
})

it('keeps the last complete legacy draft when a larger edit cannot fit either slot', async () => {
  const store = storage()
  const first = await store.boot(false)
  const note = first.add('saved')
  await first.flush()
  store.refused.add('orca:chatNoteRecovery:v1:h:w')
  first.notes.updateMobileNativeChatDraftAnnotationItem(scope, note.id, 'large'.repeat(4000))
  await first.flush()
  expect(first.failed()).toBe(true)
  store.refused.clear()
  expect((await store.boot(false)).read()).toEqual([note])
})

it('imports both parts of an oversized legacy batch before clearing its recovery slot', async () => {
  const store = storage()
  const app = await store.boot(false)
  const notes = [app.add('a'.repeat(10000)), app.add('b'.repeat(10000))]
  await app.flush()
  const upgraded = await store.boot()
  expect(upgraded.read()).toEqual(notes)
  upgraded.notes.clearMobileNativeChatDraftAnnotations(scope)
  await upgraded.flush()
  expect((await store.boot(false)).read()).toEqual([])
})

it('does not revive a fallback saved over an empty row when its deletion is refused', async () => {
  const store = storage()
  const app = await store.boot()
  store.refused.add(annotations)
  app.add()
  await app.flush()
  store.refused.clear()
  store.refused.add(chatRecoveryDeviceKey('h', 'w', 'annotations'))
  app.notes.clearMobileNativeChatDraftAnnotations(scope)
  await app.flush()
  store.refused.clear()
  expect((await store.boot()).read()).toEqual([])
})

it('retains the saved tray if neither copy of the replacement queue can be written', async () => {
  const store = storage()
  const app = await store.boot()
  const note = app.add()
  await app.flush()
  store.refused.add(main)
  store.refused.add(chatRecoveryDeviceKey('h', 'w', 'drafts'))
  app.enqueue()
  await app.flush()
  expect(app.failed()).toBe(true)
  store.refused.clear()
  const restored = await store.boot()
  expect(restored.read()).toEqual([note])
  expect(restored.queue.readMobileNativeChatOfflineSends(scope)).toEqual([])
})

it('retries a blocked transfer before retiring the original tray', async () => {
  const store = storage()
  const app = await store.boot()
  app.add()
  await app.flush()
  store.refused.add(main)
  store.refused.add(chatRecoveryDeviceKey('h', 'w', 'drafts'))
  app.enqueue()
  await app.flush()
  store.refused.clear()
  await app.flush()
  expect(app.failed()).toBe(false)
  const after = await store.boot()
  expect(after.read()).toEqual([])
  expect(after.queue.readMobileNativeChatOfflineSends(scope)).toMatchObject([
    { text, paused: 'closed' }
  ])
})

it('keeps a newer edit when a previous revision is already queued on disk', async () => {
  const store = storage()
  const app = await store.boot()
  const note = app.add()
  app.enqueue()
  app.notes.restoreMobileNativeChatDraftAnnotations(scope, [
    { ...note, comment: 'updated', updatedAt: note.updatedAt + 1 }
  ])
  await app.flush()
  const restored = await store.boot()
  expect(restored.read()).toEqual([{ ...note, comment: 'updated', updatedAt: note.updatedAt + 1 }])
  expect(restored.queue.readMobileNativeChatOfflineSends(scope)).toMatchObject([{ text }])
})

it.each(['queued', 'held'])(
  'reconciles a crash before tray cleanup for a %s send',
  async (mode) => {
    const store = storage()
    const app = await store.boot()
    const note = app.add()
    await app.flush()
    const old = store.rows.get(annotations)!
    const key = mode === 'held' ? app.begin() : app.enqueue()
    await app.flush()
    store.rows.set(annotations, old)
    const after = await store.boot()
    expect(after.read()).toEqual([])
    if (key) {
      after.drafts.returnMobileNativeChatInFlightSend(key)
      expect(after.read()).toEqual([note])
      expect(after.drafts.readMobileNativeChatDraftText(scope)).toBe('intro')
    } else {
      expect(after.queue.readMobileNativeChatOfflineSends(scope)).toMatchObject([
        { text, paused: 'closed' }
      ])
    }
  }
)
