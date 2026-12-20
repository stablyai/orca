import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  publishPageDeviceStore,
  type PageDeviceStore
} from '../../../../mobile-web-shell/bridge/page-storage/page-device-store'
import {
  PAGE_STORAGE_MAX_VALUE_CHARS,
  workspaceScopedKey
} from '../../../../mobile-web-shell/page-storage/page-storage-keys'
import { decodeDeviceStoreValue } from '../../../../device-store/device-store-value-codec'
import { resetDurableDraftRowsForTests } from '../../../../drafts/durable-draft-rows'
import type {
  MobileNativeChatSendIntent,
  MobileNativeChatSendOutcome
} from '../delivery/mobile-native-chat-send'

const backingMap = vi.hoisted(() => new Map<string, string>())
const storageFault = vi.hoisted(
  (): { readMode: 'ok' | 'reject'; removeMode: 'ok' | 'stale' | 'reject' } => ({
    readMode: 'ok',
    removeMode: 'ok'
  })
)
const memoryStorage = vi.hoisted(() => ({
  getItem: async (key: string) => {
    if (storageFault.readMode === 'reject') {
      throw new Error('transient getItem failure')
    }
    return backingMap.get(key) ?? null
  },
  setItem: async (key: string, value: string) => {
    backingMap.set(key, value)
  },
  removeItem: async (key: string) => {
    if (storageFault.removeMode === 'reject') {
      throw new Error('transient removeItem failure')
    }
    if (storageFault.removeMode === 'stale') {
      // Simulate a page store that resolved a refused delete without removing the key.
      return
    }
    backingMap.delete(key)
  },
  multiGet: async (keys: readonly string[]) =>
    keys.map((key) => [key, backingMap.get(key) ?? null] as const),
  clear: async () => {
    backingMap.clear()
  }
}))

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: memoryStorage
}))

function createInMemoryDeviceStore(): {
  store: PageDeviceStore
  tables: Record<'cache' | 'draft', Map<string, string>>
} {
  const tables: Record<'cache' | 'draft', Map<string, string>> = {
    cache: new Map(),
    draft: new Map()
  }
  const store: PageDeviceStore = {
    available: () => true,
    scopedAnnotations: true,
    read: async (table, keys) => ({
      status: 'ok',
      values: keys.map((key) => tables[table].get(key) ?? null)
    }),
    write: async (table, ops) => {
      for (const op of ops) {
        if (op.value === null) {
          tables[table].delete(op.key)
        } else {
          tables[table].set(op.key, op.value)
        }
      }
      return { written: true }
    }
  }
  return { store, tables }
}

async function bootFreshSessionModules(deviceStore: PageDeviceStore | null = null) {
  vi.resetModules()
  const durable = await import('../../../../drafts/durable-draft-rows')
  durable.resetDurableDraftRowsForTests()
  const pageDeviceStore =
    await import('../../../../mobile-web-shell/bridge/page-storage/page-device-store')
  pageDeviceStore.publishPageDeviceStore(deviceStore)
  const draftStore = await import('../drafts/mobile-native-chat-draft-store')
  const draftInputs = await import('../drafts/mobile-native-chat-draft-inputs')
  const draftPersistence = await import('../drafts/mobile-native-chat-draft-persistence')
  const annotationsPersistence = await import('./mobile-native-chat-annotations-persistence')
  const draftAnnotations = await import('./mobile-native-chat-draft-annotations')
  const inFlight = await import('../delivery/mobile-native-chat-in-flight-sends')
  const inFlightAnnotations = await import('./mobile-native-chat-in-flight-annotations')
  const offlineSends = await import('../delivery/mobile-native-chat-offline-sends')
  const bridge = await import('../delivery/use-mobile-structured-native-chat-send-bridge')
  const annotations = await import('./mobile-native-chat-annotations')
  return {
    draftStore,
    draftInputs,
    draftPersistence,
    annotationsPersistence,
    draftAnnotations,
    inFlight,
    inFlightAnnotations,
    offlineSends,
    bridge,
    annotations
  }
}

type SessionModules = Awaited<ReturnType<typeof bootFreshSessionModules>>

function beginAnnotatedInFlightSend(
  mods: SessionModules,
  scope: string,
  text: string,
  intent: MobileNativeChatSendIntent,
  sentAt = 100
): string {
  return mods.inFlight.beginMobileNativeChatInFlightSend(
    {
      draftKey: scope,
      draftDestination: mods.draftInputs.mobileNativeChatDraftDestination(scope),
      draftEditGeneration: 0,
      pendingKey: null,
      normalizedText: text,
      boundary: { afterMessageId: null, afterMessageTimestamp: null },
      sentAt
    },
    'structured',
    text,
    { intent }
  )!
}

async function bootAndLoad(
  deviceStore: PageDeviceStore | null,
  hostId: string,
  worktreeId: string
): Promise<SessionModules> {
  const mods = await bootFreshSessionModules(deviceStore)
  await mods.draftPersistence.loadMobileNativeChatDrafts(hostId, worktreeId)
  return mods
}

const readNotes = (mods: SessionModules, scope: string) =>
  mods.draftInputs.readMobileNativeChatDraftInputs(scope).annotations

const addNote = (mods: SessionModules, scope: string, quote: string, comment: string, now = 100) =>
  mods.draftAnnotations.addMobileNativeChatDraftAnnotation(scope, { quote, comment, now })!

async function seedLegacySlotAnnotation() {
  const scope = 'h\0w\0a'
  const first = await bootAndLoad(null, 'h', 'w')
  addNote(first, scope, 'old', 'A')
  await first.annotationsPersistence.flushMobileNativeChatAnnotationsSave(scope)
  return {
    legacyKey: first.annotationsPersistence.mobileNativeChatAnnotationsLegacyKey('h', 'w'),
    deviceKey: first.annotationsPersistence.mobileNativeChatAnnotationsDeviceKey('h', 'w')
  }
}

afterEach(async () => {
  storageFault.readMode = 'ok'
  storageFault.removeMode = 'ok'
  publishPageDeviceStore(null)
  await memoryStorage.clear()
  resetDurableDraftRowsForTests()
})

describe('isolated versioned annotation persistence (legacy & device store)', () => {
  it('keeps large annotations out of the 16 KiB legacy main draft quota so other tabs are never evicted', async () => {
    const hostId = 'host-quota'
    const worktreeId = 'wt-quota'
    const tabA = `${hostId}\0${worktreeId}\0tab-a`
    const tabB = `${hostId}\0${worktreeId}\0tab-b`
    const tabC = `${hostId}\0${worktreeId}\0tab-c`

    const first = await bootAndLoad(null, hostId, worktreeId)

    // Fill tab-a with >12 KiB of annotations and tabs b/c with normal unsent prose drafts.
    for (let i = 0; i < 6; i += 1) {
      first.draftAnnotations.addMobileNativeChatDraftAnnotation(tabA, {
        quote: `passage-${i} ${'q'.repeat(1_000)}`,
        comment: `comment-${i} ${'c'.repeat(1_000)}`,
        now: 1_000 + i
      })
    }
    first.draftStore.setMobileNativeChatDraftText(tabB, `tab-b-draft ${'b'.repeat(5_000)}`)
    first.draftStore.setMobileNativeChatDraftText(tabC, `tab-c-draft ${'c'.repeat(5_000)}`)
    await first.draftPersistence.flushMobileNativeChatDraftSave(tabA)
    await first.draftPersistence.flushMobileNativeChatDraftSave(tabB)
    await first.draftPersistence.flushMobileNativeChatDraftSave(tabC)

    const mainKey = workspaceScopedKey('orca:terminalDrafts:', hostId, worktreeId)
    const annotationsKey = first.annotationsPersistence.mobileNativeChatAnnotationsLegacyKey(
      hostId,
      worktreeId
    )
    const mainRaw = await memoryStorage.getItem(mainKey)
    const annotationsRaw = await memoryStorage.getItem(annotationsKey)
    expect(mainRaw).not.toBeNull()
    expect(mainRaw!.length).toBeLessThanOrEqual(PAGE_STORAGE_MAX_VALUE_CHARS)
    expect(mainRaw).not.toContain('passage-0')
    expect(annotationsRaw).not.toBeNull()
    expect(annotationsRaw!.length).toBeLessThanOrEqual(PAGE_STORAGE_MAX_VALUE_CHARS)

    // Cold restart: both text tabs AND the pure-annotation tab restore cleanly.
    const second = await bootAndLoad(null, hostId, worktreeId)
    expect(second.draftStore.readMobileNativeChatDraftText(tabB)).toContain('tab-b-draft')
    expect(second.draftStore.readMobileNativeChatDraftText(tabC)).toContain('tab-c-draft')
    expect(readNotes(second, tabA).length).toBe(6)
  })

  it('survives a downgrade where an older client rewrites the main draft row without knowing about annotations', async () => {
    const hostId = 'host-downgrade'
    const worktreeId = 'wt-downgrade'
    const pureTab = `${hostId}\0${worktreeId}\0tab-pure`
    const mixedTab = `${hostId}\0${worktreeId}\0tab-mixed`

    const first = await bootAndLoad(null, hostId, worktreeId)

    addNote(first, pureTab, 'pure quote', 'pure comment', 100)
    first.draftStore.setMobileNativeChatDraftText(mixedTab, 'mixed prose')
    addNote(first, mixedTab, 'mixed quote', 'mixed comment', 200)
    await first.draftPersistence.flushMobileNativeChatDraftSave(pureTab)
    await first.draftPersistence.flushMobileNativeChatDraftSave(mixedTab)

    // Simulate an older (merge-base) client reading and rewriting the main draft row (dropping pureTab & any unknown keys).
    const mainKey = workspaceScopedKey('orca:terminalDrafts:', hostId, worktreeId)
    const olderMainRaw = await memoryStorage.getItem(mainKey)
    const olderMainParsed = JSON.parse(olderMainRaw ?? '{}') as {
      chatDrafts?: Record<string, Record<string, unknown>>
    }
    expect(olderMainParsed.chatDrafts?.['tab-pure']).toBeUndefined()
    expect(olderMainParsed.chatDrafts?.['tab-mixed']?.annotations).toBeUndefined()
    await memoryStorage.setItem(
      mainKey,
      JSON.stringify({
        chatDrafts: {
          'tab-mixed': {
            text: 'mixed prose edited on old build',
            skills: [],
            images: [],
            files: [],
            inFlight: []
          }
        }
      })
    )

    // Upgrade back: both pure-annotation tab and mixed tab restore their annotations intact.
    const upgraded = await bootFreshSessionModules()
    await upgraded.draftPersistence.loadMobileNativeChatDrafts(hostId, worktreeId)
    expect(upgraded.draftStore.readMobileNativeChatDraftText(mixedTab)).toBe(
      'mixed prose edited on old build'
    )
    expect(upgraded.draftInputs.readMobileNativeChatDraftInputs(pureTab).annotations).toMatchObject(
      [{ quote: 'pure quote', comment: 'pure comment' }]
    )
    expect(
      upgraded.draftInputs.readMobileNativeChatDraftInputs(mixedTab).annotations
    ).toMatchObject([{ quote: 'mixed quote', comment: 'mixed comment' }])
  })

  it('persists pure, mixed, and in-flight annotations across cold restart in WKWebView device store and cleans up on clear/consume/close', async () => {
    const { store, tables } = createInMemoryDeviceStore()
    publishPageDeviceStore(store)

    const hostId = 'host-ios'
    const worktreeId = 'wt-ios'
    const pureTab = `${hostId}\0${worktreeId}\0tab-pure`
    const inFlightTab = `${hostId}\0${worktreeId}\0tab-inflight`

    const first = await bootFreshSessionModules(store)
    await first.draftPersistence.loadMobileNativeChatDrafts(hostId, worktreeId)

    const notePure = addNote(first, pureTab, 'ios passage', 'ios note', 10)
    const noteInFlight = addNote(first, inFlightTab, 'in-flight passage', 'in-flight note', 20)

    const sendId = beginAnnotatedInFlightSend(
      first,
      inFlightTab,
      'raw prose\n\n> in-flight passage\n\nin-flight note',
      { annotations: { items: [noteInFlight], composerText: 'raw prose' } },
      50
    )
    await first.draftPersistence.flushMobileNativeChatDraftSave(pureTab)
    await first.draftPersistence.flushMobileNativeChatDraftSave(inFlightTab)

    const annotationsDeviceKey = first.annotationsPersistence.mobileNativeChatAnnotationsDeviceKey(
      hostId,
      worktreeId
    )
    expect(tables.draft.has(annotationsDeviceKey)).toBe(true)

    // Cold restart with the same device store: pure tab & in-flight annotations both restore cleanly.
    const second = await bootFreshSessionModules(store)
    await second.draftPersistence.loadMobileNativeChatDrafts(hostId, worktreeId)

    expect(second.draftInputs.readMobileNativeChatDraftInputs(pureTab).annotations).toEqual([
      notePure
    ])
    // Return the restored in-flight send -> raw composer prose and annotation restore without Markdown duplication.
    second.draftStore.returnMobileNativeChatInFlightSend(sendId)
    expect(second.draftStore.readMobileNativeChatDraftText(inFlightTab)).toBe('raw prose')
    expect(second.draftInputs.readMobileNativeChatDraftInputs(inFlightTab).annotations).toEqual([
      noteInFlight
    ])

    // Cleanup: clear pureTab and close inFlightTab -> device store entry is deleted (no garbage left).
    second.draftAnnotations.clearMobileNativeChatDraftAnnotations(pureTab)
    second.draftStore.closeMobileNativeChatTabDraft(inFlightTab)
    await second.draftPersistence.flushMobileNativeChatDraftSave(pureTab)
    await second.draftPersistence.flushMobileNativeChatDraftSave(inFlightTab)
    expect(tables.draft.has(annotationsDeviceKey)).toBe(false)
  })

  it('uses only the scoped legacy slot when an older store grants access across workspaces', async () => {
    const { store, tables } = createInMemoryDeviceStore()
    const scope = 'h\0w\0a'
    const { legacyKey, deviceKey } = await seedLegacySlotAnnotation()
    const first = await bootAndLoad({ ...store, scopedAnnotations: undefined }, 'h', 'w')
    addNote(first, scope, 'new', 'B')
    await first.annotationsPersistence.flushMobileNativeChatAnnotationsSave(scope)
    expect(tables.draft.has(deviceKey)).toBe(false)
    expect(backingMap.get(legacyKey)).toContain('new')
    expect(readNotes(await bootAndLoad(store, 'h', 'w'), scope)).toMatchObject([
      { comment: 'A' },
      { comment: 'B' }
    ])
  })

  it.each([true, false])(
    'recovers legacy-only tabs after a failed read (recovered before save: %s)',
    async (recovered) => {
      const { store } = createInMemoryDeviceStore()
      const a = 'h\0w\0a'
      const b = 'h\0w\0b'
      const { legacyKey } = await seedLegacySlotAnnotation()
      const original = backingMap.get(legacyKey)
      storageFault.readMode = 'reject'
      const first = await bootAndLoad(store, 'h', 'w')
      if (recovered) {
        storageFault.readMode = 'ok'
      }
      const added = addNote(first, b, 'new', 'B')
      await first.annotationsPersistence.flushMobileNativeChatAnnotationsSave(b)
      if (recovered) {
        expect(readNotes(first, a)).toMatchObject([{ comment: 'A' }])
        expect(backingMap.has(legacyKey)).toBe(false)
      } else {
        expect(backingMap.get(legacyKey)).toBe(original)
      }
      storageFault.readMode = 'ok'
      const restarted = await bootAndLoad(store, 'h', 'w')
      expect(readNotes(restarted, a)).toMatchObject([{ comment: 'A' }])
      expect(readNotes(restarted, b)).toEqual([added])
      expect(backingMap.has(legacyKey)).toBe(false)
    }
  )

  it.each([true, false])(
    'merges same-tab additions during an unread migration (recovered: %s)',
    async (recovered) => {
      const { store } = createInMemoryDeviceStore()
      const scope = 'h\0w\0a'
      await seedLegacySlotAnnotation()
      storageFault.readMode = 'reject'
      const first = await bootAndLoad(store, 'h', 'w')
      storageFault.readMode = recovered ? 'ok' : 'reject'
      addNote(first, scope, 'new', 'B')
      await first.annotationsPersistence.flushMobileNativeChatAnnotationsSave(scope)
      storageFault.readMode = 'ok'
      const second = await bootAndLoad(store, 'h', 'w')
      expect(readNotes(second, scope).map((note) => note.comment)).toEqual(['A', 'B'])
    }
  )

  it('keeps the only durable copy through refused migration and save, then retries on restart', async () => {
    const { store } = createInMemoryDeviceStore()
    const a = 'h\0w\0a'
    const b = 'h\0w\0b'
    const { legacyKey } = await seedLegacySlotAnnotation()
    const original = backingMap.get(legacyKey)
    const refuse: PageDeviceStore['write'] = async () => ({ written: false, refusal: 'over-cap' })
    const first = await bootAndLoad({ ...store, write: refuse }, 'h', 'w')
    expect(readNotes(first, a)).toMatchObject([{ comment: 'A' }])
    addNote(first, b, 'new', 'B')
    await first.annotationsPersistence.flushMobileNativeChatAnnotationsSave(b)
    expect(backingMap.get(legacyKey)).toBe(original)
    const restarted = await bootAndLoad(store, 'h', 'w')
    expect(readNotes(restarted, a)).toMatchObject([{ comment: 'A' }])
    expect(backingMap.has(legacyKey)).toBe(false)
  })

  it.each([true, false])(
    'does not erase an unread future version (previous migration: %s)',
    async (pending) => {
      const { store } = createInMemoryDeviceStore()
      const a = 'h\0w\0a'
      const { legacyKey } = await seedLegacySlotAnnotation()
      if (pending) {
        storageFault.removeMode = 'reject'
        await bootAndLoad(store, 'h', 'w')
      }
      const future = JSON.stringify({ v: 2, tabs: { a: 'unknown' } })
      backingMap.set(legacyKey, future)
      storageFault.removeMode = 'ok'
      storageFault.readMode = 'reject'
      const first = await bootAndLoad(store, 'h', 'w')
      expect(backingMap.get(legacyKey)).toBe(future)
      storageFault.readMode = 'ok'
      addNote(first, a, 'new', 'B')
      await first.annotationsPersistence.flushMobileNativeChatAnnotationsSave(a)
      await bootAndLoad(store, 'h', 'w')
      expect(backingMap.get(legacyKey)).toBe(future)
    }
  )

  it('keeps the device marker when the web page accepts cleanup but native storage drops it', async () => {
    const { store, tables } = createInMemoryDeviceStore()
    const scope = 'h\0w\0a'
    const { legacyKey, deviceKey } = await seedLegacySlotAnnotation()
    const page = await import('../../../../mobile-web-shell/bridge/page-storage/page-async-storage')
    page.publishPageStorage(Object.fromEntries(backingMap), () => true, 'h', '/h/h/session/w')
    vi.doMock('@react-native-async-storage/async-storage', () => ({ default: page.default }))
    try {
      const first = await bootAndLoad(store, 'h', 'w')
      expect(readNotes(first, scope)).toHaveLength(1)
      first.draftAnnotations.clearMobileNativeChatDraftAnnotations(scope)
      await first.annotationsPersistence.flushMobileNativeChatAnnotationsSave(scope)
      expect(await page.default.getItem(legacyKey)).toBeNull()
      expect(backingMap.has(legacyKey)).toBe(true)
      expect(decodeDeviceStoreValue(tables.draft.get(deviceKey)!)).toMatchObject({
        tabs: {},
        legacyClearPending: true
      })
      page.publishPageStorage(Object.fromEntries(backingMap), () => true, 'h', '/h/h/session/w')
      expect(readNotes(await bootAndLoad(store, 'h', 'w'), scope)).toEqual([])
    } finally {
      vi.doMock('@react-native-async-storage/async-storage', () => ({ default: memoryStorage }))
    }
  })

  it.each(['stale', 'reject'] as const)(
    'does not resurrect a discarded note after %s removal, even on a legacy-only boot',
    async (mode) => {
      const { store, tables } = createInMemoryDeviceStore()
      const scope = 'h\0w\0a'
      const { legacyKey, deviceKey } = await seedLegacySlotAnnotation()
      storageFault.removeMode = mode
      const migrated = await bootAndLoad(store, 'h', 'w')
      expect(readNotes(migrated, scope)).toHaveLength(1)
      migrated.draftAnnotations.clearMobileNativeChatDraftAnnotations(scope)
      await migrated.annotationsPersistence.flushMobileNativeChatAnnotationsSave(scope)
      expect(backingMap.get(legacyKey)).toEqual('{"v":1,"tabs":{}}')
      expect(decodeDeviceStoreValue(tables.draft.get(deviceKey)!)).toMatchObject({
        v: 1,
        tabs: {},
        legacyClearPending: true
      })
      expect(readNotes(await bootAndLoad(null, 'h', 'w'), scope)).toEqual([])
      const stillFailing = await bootAndLoad(store, 'h', 'w')
      expect(readNotes(stillFailing, scope)).toEqual([])
      expect(tables.draft.has(deviceKey)).toBe(true)
      storageFault.removeMode = 'ok'
      await stillFailing.annotationsPersistence.flushMobileNativeChatAnnotationsSave(scope)
      expect(backingMap.has(legacyKey)).toBe(false)
      expect(tables.draft.has(deviceKey)).toBe(false)
      expect(readNotes(await bootAndLoad(store, 'h', 'w'), scope)).toEqual([])
    }
  )

  it.each([true, false])(
    'restores only the missing tab, never the cleared device tab (read recovered: %s)',
    async (recovered) => {
      const { store, tables } = createInMemoryDeviceStore()
      const a = 'h\0w\0a'
      const b = 'h\0w\0b'
      const seed = await bootAndLoad(store, 'h', 'w')
      const note = addNote(seed, a, 'duplicated', 'A')
      await seed.annotationsPersistence.flushMobileNativeChatAnnotationsSave(a)
      const legacyKey = seed.annotationsPersistence.mobileNativeChatAnnotationsLegacyKey('h', 'w')
      const deviceKey = seed.annotationsPersistence.mobileNativeChatAnnotationsDeviceKey('h', 'w')
      const raw = JSON.stringify({
        v: 1,
        tabs: {
          a: { annotations: [note] },
          b: { annotations: [{ ...note, id: 'other', comment: 'B' }] }
        }
      })
      backingMap.set(legacyKey, raw)
      storageFault.readMode = 'reject'
      const first = await bootAndLoad(store, 'h', 'w')
      expect(readNotes(first, a)).toEqual([note])
      if (recovered) {
        storageFault.readMode = 'ok'
      }
      first.draftAnnotations.clearMobileNativeChatDraftAnnotations(a)
      await first.annotationsPersistence.flushMobileNativeChatAnnotationsSave(a)
      if (!recovered) {
        expect(backingMap.get(legacyKey)).toBe(raw)
        expect(decodeDeviceStoreValue(tables.draft.get(deviceKey)!)).toEqual({
          v: 1,
          tabs: {},
          legacyUnread: ['a']
        })
      }
      storageFault.readMode = 'ok'
      const restarted = await bootAndLoad(store, 'h', 'w')
      expect(readNotes(restarted, a)).toEqual([])
      expect(readNotes(restarted, b)).toMatchObject([{ comment: 'B' }])
      expect(backingMap.has(legacyKey)).toBe(false)
    }
  )

  it('deletes the device row completely when clearing annotations with no legacy slot present', async () => {
    const { store, tables } = createInMemoryDeviceStore()
    const hostId = 'h'
    const worktreeId = 'w'
    const scope = 'h\0w\0a'
    const first = await bootAndLoad(store, hostId, worktreeId)
    addNote(first, scope, 'clean quote', 'clean comment')
    await first.draftPersistence.flushMobileNativeChatDraftSave(scope)
    const legacyKey = first.annotationsPersistence.mobileNativeChatAnnotationsLegacyKey('h', 'w')
    const deviceKey = first.annotationsPersistence.mobileNativeChatAnnotationsDeviceKey('h', 'w')
    expect(backingMap.has(legacyKey)).toBe(false)
    expect(tables.draft.has(deviceKey)).toBe(true)

    first.draftAnnotations.clearMobileNativeChatDraftAnnotations(scope)
    await first.draftPersistence.flushMobileNativeChatDraftSave(scope)
    expect(backingMap.has(legacyKey)).toBe(false)
    expect(tables.draft.has(deviceKey)).toBe(false)

    const second = await bootAndLoad(store, hostId, worktreeId)
    expect(readNotes(second, scope)).toEqual([])
    expect(tables.draft.has(deviceKey)).toBe(false)
  })

  it('isolates device-store annotation rows across hosts that share the same worktreeId', async () => {
    const { store, tables } = createInMemoryDeviceStore()
    const worktreeId = 'wt-shared'
    const scopeA = `host-a\0${worktreeId}\0tab-1`
    const scopeB = `host-b\0${worktreeId}\0tab-1`

    const first = await bootFreshSessionModules(store)
    await first.draftPersistence.loadMobileNativeChatDrafts('host-a', worktreeId)
    await first.draftPersistence.loadMobileNativeChatDrafts('host-b', worktreeId)

    const { mobileNativeChatAnnotationsDeviceKey: deviceKey } = first.annotationsPersistence
    const keyA = deviceKey('host-a', worktreeId)
    const keyB = deviceKey('host-b', worktreeId)
    expect(keyA).not.toBe(keyB)

    addNote(first, scopeA, 'host A quote', 'host A comment', 10)
    addNote(first, scopeB, 'host B quote', 'host B comment', 20)
    await first.draftPersistence.flushMobileNativeChatDraftSave(scopeA)
    await first.draftPersistence.flushMobileNativeChatDraftSave(scopeB)
    expect(tables.draft.has(keyA)).toBe(true)
    expect(tables.draft.has(keyB)).toBe(true)

    // Clearing host-a must not disturb host-b.
    first.draftAnnotations.clearMobileNativeChatDraftAnnotations(scopeA)
    await first.draftPersistence.flushMobileNativeChatDraftSave(scopeA)

    const second = await bootFreshSessionModules(store)
    await second.draftPersistence.loadMobileNativeChatDrafts('host-a', worktreeId)
    await second.draftPersistence.loadMobileNativeChatDrafts('host-b', worktreeId)
    expect(second.draftInputs.readMobileNativeChatDraftInputs(scopeA).annotations).toEqual([])
    expect(second.draftInputs.readMobileNativeChatDraftInputs(scopeB).annotations).toMatchObject([
      { quote: 'host B quote', comment: 'host B comment' }
    ])
  })
})

describe('targetSelection in-flight return with annotations (zero duplication)', () => {
  it('restores pure-annotation targetSelection send to the tray without queueing duplicate Markdown', async () => {
    const scope = 'host\0wt\0tab-target-pure'
    const mods = await bootFreshSessionModules()
    const note = addNote(mods, scope, 'selected passage', 'initial review note')
    const composed = mods.annotations.composeAnnotatedMessageText('', [note])
    const sendId = beginAnnotatedInFlightSend(mods, scope, composed, {
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.3-astra' } },
      annotations: { items: [note], composerText: '' }
    })
    // Consume annotations as if send left the tray before returning.
    mods.draftAnnotations.consumeMobileNativeChatDraftAnnotations(scope, [note])
    expect(readNotes(mods, scope)).toHaveLength(0)

    mods.draftStore.returnMobileNativeChatInFlightSend(sendId)

    // Pure-annotation send restores to the tray (editable/deletable) and adds zero duplicate cards to offline queue.
    expect(mods.offlineSends.readMobileNativeChatOfflineSends(scope)).toHaveLength(0)
    expect(readNotes(mods, scope)).toEqual([note])

    // Editing and deleting in tray works normally, and resending produces exactly one message.
    mods.draftAnnotations.updateMobileNativeChatDraftAnnotationItem(
      scope,
      note.id,
      'edited note',
      200
    )
    expect(readNotes(mods, scope)[0]?.comment).toBe('edited note')
    mods.draftAnnotations.removeMobileNativeChatDraftAnnotationItem(scope, note.id)
    expect(readNotes(mods, scope)).toHaveLength(0)
  })

  it('restores text+annotation targetSelection send to tray and queues only raw composerText without annotation Markdown', async () => {
    const scope = 'host\0wt\0tab-target-mixed'
    const mods = await bootFreshSessionModules()
    const note = addNote(mods, scope, 'migration step', 'confirm rollback path')
    const composerText = 'Please address this before merging:'
    const composed = mods.annotations.composeAnnotatedMessageText(composerText, [note])
    const sendId = beginAnnotatedInFlightSend(mods, scope, composed, {
      targetSelection: { agent: 'codex' },
      annotations: { items: [note], composerText }
    })
    mods.draftAnnotations.consumeMobileNativeChatDraftAnnotations(scope, [note])

    mods.draftStore.returnMobileNativeChatInFlightSend(sendId)

    // Tray gets the annotation back for editing/deleting.
    const tray = mods.draftInputs.readMobileNativeChatDraftInputs(scope).annotations
    expect(tray).toEqual([note])

    // Offline queue gets ONLY the raw composer prose with targetSelection — never the annotation Markdown.
    const queued = mods.offlineSends.readMobileNativeChatOfflineSends(scope)
    expect(queued).toHaveLength(1)
    expect(queued[0]?.text).toBe(composerText)
    expect(queued[0]?.text).not.toContain('> migration step')
    expect(queued[0]?.targetSelection).toEqual({ agent: 'codex' })
    expect(queued[0]?.paused).toBe('failed')

    // User edits the annotation in the tray, resumes the offline queue, and sends the tray annotation:
    // the prose card sends once without annotation Markdown, and the edited annotation sends once.
    mods.draftAnnotations.updateMobileNativeChatDraftAnnotationItem(
      scope,
      note.id,
      'confirm rollback and add dry-run',
      200
    )
    const offlineHook = await import('../delivery/use-mobile-native-chat-offline-sends')
    const delivered: Array<{ text: string; target?: string }> = []
    let queueHandle: ReturnType<typeof offlineHook.useMobileNativeChatOfflineQueue> | null = null

    function QueueHarness() {
      queueHandle = offlineHook.useMobileNativeChatOfflineQueue({
        scope,
        inputLockReason: null,
        held: false,
        send: async (text, intent) => {
          delivered.push({ text, target: intent?.targetSelection?.agent })
          return true
        }
      })
      return null
    }

    let renderer: ReactTestRenderer | null = null
    await act(async () => {
      renderer = create(createElement(QueueHarness))
    })
    await act(async () => {
      await queueHandle!.resume()
    })
    const editedNotes = mods.draftInputs.readMobileNativeChatDraftInputs(scope).annotations
    const trayPayload = mods.annotations.composeAnnotatedMessageText('', editedNotes)
    await act(async () => {
      await queueHandle!.send(trayPayload, {
        annotations: { items: editedNotes, composerText: '' }
      })
    })
    act(() => renderer?.unmount())

    expect(delivered).toEqual([
      { text: composerText, target: 'codex' },
      { text: '> migration step\n\nconfirm rollback and add dry-run', target: undefined }
    ])
    expect(delivered.filter((entry) => entry.text.includes('> migration step'))).toHaveLength(1)
  })
})

describe('deleted annotation tombstones during send', () => {
  it('never resurrects a single deleted annotation or cleared annotations when a send is rejected and returned', async () => {
    const scope = 'host\0wt\0tab-tombstone'
    const mods = await bootFreshSessionModules()
    const a1 = addNote(mods, scope, 'first quote', 'first comment', 100)
    const a2 = addNote(mods, scope, 'second quote', 'second comment', 200)

    // User deletes a1 while send carrying [a1, a2] is in flight.
    mods.draftAnnotations.removeMobileNativeChatDraftAnnotationItem(scope, a1.id)
    expect(readNotes(mods, scope)).toEqual([a2])

    // Send is rejected and attempts to restore [a1, a2] -> a1 stays deleted, a2 remains intact.
    mods.draftAnnotations.restoreMobileNativeChatDraftAnnotations(scope, [a1, a2])
    expect(readNotes(mods, scope)).toEqual([a2])

    // Now user clears all annotations while another send carrying [a2] is in flight -> a2 stays deleted on return.
    mods.draftAnnotations.clearMobileNativeChatDraftAnnotations(scope)
    expect(readNotes(mods, scope)).toEqual([])
    mods.draftAnnotations.restoreMobileNativeChatDraftAnnotations(scope, [a2])
    expect(readNotes(mods, scope)).toEqual([])
  })

  it('prunes deleted or cleared annotations from persisted in-flight metadata so cold-restart return never resurrects them', async () => {
    const { store } = createInMemoryDeviceStore()
    const hostId = 'host-prune'
    const worktreeId = 'wt-prune'
    const partialScope = `${hostId}\0${worktreeId}\0tab-partial`
    const clearedScope = `${hostId}\0${worktreeId}\0tab-cleared`

    const first = await bootAndLoad(store, hostId, worktreeId)
    const a1 = addNote(first, partialScope, 'drop me', 'deleted mid-send', 10)
    const a2 = addNote(first, partialScope, 'keep me', 'survives mid-send', 20)
    const partialText = first.annotations.composeAnnotatedMessageText('partial prose', [a1, a2])
    const partialSendId = beginAnnotatedInFlightSend(
      first,
      partialScope,
      partialText,
      { annotations: { items: [a1, a2], composerText: 'partial prose' } },
      30
    )

    const c1 = addNote(first, clearedScope, 'clear one', 'cleared all mid-send', 40)
    const clearedText = first.annotations.composeAnnotatedMessageText('raw prose only', [c1])
    const clearedSendId = beginAnnotatedInFlightSend(
      first,
      clearedScope,
      clearedText,
      { annotations: { items: [c1], composerText: 'raw prose only' } },
      50
    )

    // Delete single annotation from partialScope and Clear all on clearedScope while both sends are unsettled.
    first.draftAnnotations.removeMobileNativeChatDraftAnnotationItem(partialScope, a1.id)
    first.draftAnnotations.clearMobileNativeChatDraftAnnotations(clearedScope)
    await first.draftPersistence.flushMobileNativeChatDraftSave(partialScope)
    await first.draftPersistence.flushMobileNativeChatDraftSave(clearedScope)

    // Cold restart and return both unsettled sends.
    const restarted = await bootAndLoad(store, hostId, worktreeId)
    restarted.draftStore.returnMobileNativeChatInFlightSend(partialSendId)
    expect(restarted.draftStore.readMobileNativeChatDraftText(partialScope)).toBe('partial prose')
    expect(readNotes(restarted, partialScope)).toEqual([a2])

    restarted.draftStore.returnMobileNativeChatInFlightSend(clearedSendId)
    expect(restarted.draftStore.readMobileNativeChatDraftText(clearedScope)).toBe('raw prose only')
    expect(readNotes(restarted, clearedScope)).toEqual([])
  })

  it('never evicts tombstones for an unsettled 257-annotation send on Clear all', async () => {
    const scope = 'host\0wt\0tab-257'
    const mods = await bootFreshSessionModules()
    const notes = Array.from({ length: 257 }, (_, idx) =>
      addNote(mods, scope, `quote-${idx}`, `comment-${idx}`, 1_000 + idx)
    )
    expect(notes).toHaveLength(257)
    const composed = mods.annotations.composeAnnotatedMessageText('', notes)
    const sendId = beginAnnotatedInFlightSend(
      mods,
      scope,
      composed,
      { annotations: { items: notes, composerText: '' } },
      2_000
    )

    mods.draftAnnotations.clearMobileNativeChatDraftAnnotations(scope)
    expect(readNotes(mods, scope)).toEqual([])

    // Restoring all 257 notes from a send closure (before settlement) resurrects 0 notes — not even #1.
    mods.draftAnnotations.restoreMobileNativeChatDraftAnnotations(scope, notes)
    expect(readNotes(mods, scope)).toEqual([])

    mods.inFlight.settleMobileNativeChatInFlightSend(sendId, 'kept')
  })

  it('skips late async in-flight annotation hydration for already-settled sends and cleans orphan storage', async () => {
    const { store, tables } = createInMemoryDeviceStore()
    const hostId = 'host-late'
    const worktreeId = 'wt-late'
    const scope = `${hostId}\0${worktreeId}\0tab-late`

    const first = await bootAndLoad(store, hostId, worktreeId)
    const note = addNote(first, scope, 'late hydration quote', 'late hydration note')
    const text = first.annotations.composeAnnotatedMessageText('', [note])
    const sendId = beginAnnotatedInFlightSend(first, scope, text, {
      annotations: { items: [note], composerText: '' }
    })
    await first.draftPersistence.flushMobileNativeChatDraftSave(scope)
    const deviceKey = first.annotationsPersistence.mobileNativeChatAnnotationsDeviceKey(
      hostId,
      worktreeId
    )
    expect(tables.draft.has(deviceKey)).toBe(true)

    // Cold boot: register main in-flight send and settle it BEFORE late hydration arrives.
    const second = await bootFreshSessionModules(store)
    second.inFlight.registerSavedMobileNativeChatInFlightSends(scope, [
      {
        id: sendId,
        kind: 'structured',
        text,
        skills: [],
        images: [],
        files: [],
        sessionId: null,
        normalizedText: text,
        baselineTailMessageId: null
      }
    ])
    second.inFlight.settleMobileNativeChatInFlightSend(sendId, 'sent')

    // Late hydration arrives with the settled send's metadata: it must be ignored and pruned from storage.
    await second.annotationsPersistence.loadMobileNativeChatAnnotations(hostId, worktreeId)
    await second.annotationsPersistence.flushMobileNativeChatAnnotationsSave(scope)

    expect(second.inFlightAnnotations.readInFlightSendAnnotations(sendId)).toBeNull()
    expect(second.inFlightAnnotations.readMobileNativeChatInFlightAnnotationsByScope().size).toBe(0)
    expect(tables.draft.has(deviceKey)).toBe(false)
  })
})

describe('structured send bridge unknown delivery preserves annotations', () => {
  it('reports unknown outcome for unconfirmed host commands and does not consume restored annotations', async () => {
    const scope = 'host\0wt\0tab-bridge-unknown'
    const mods = await bootFreshSessionModules()
    const note = addNote(mods, scope, 'bridge passage', 'bridge comment')

    let bridgeHandle: ReturnType<
      typeof mods.bridge.useMobileStructuredNativeChatSendBridge
    > | null = null
    const sendStructured = vi.fn(async (): Promise<MobileNativeChatSendOutcome> => 'unknown')

    function Harness() {
      bridgeHandle = mods.bridge.useMobileStructuredNativeChatSendBridge({
        agent: 'claude',
        sendStructured,
        captureSendOrigin: (text) => ({
          draftKey: scope,
          draftDestination: mods.draftInputs.mobileNativeChatDraftDestination(scope),
          draftEditGeneration: 0,
          pendingKey: null,
          normalizedText: text,
          boundary: { afterMessageId: null, afterMessageTimestamp: null },
          sentAt: 100
        }),
        clearDraftForSend: () => {},
        restoreRejectedDraft: () => {},
        holdUnconfirmed: vi.fn(),
        onSendError: vi.fn()
      })
      return null
    }

    let renderer: ReactTestRenderer | null = null
    await act(async () => {
      renderer = create(createElement(Harness))
    })

    const observedOutcomes: MobileNativeChatSendOutcome[] = []
    const intent: MobileNativeChatSendIntent = {
      annotations: { items: [note], composerText: '' },
      onOutcome: (outcome) => observedOutcomes.push(outcome)
    }

    let outcome: MobileNativeChatSendOutcome | undefined
    await act(async () => {
      outcome = await bridgeHandle!.sendWithOutcome(
        '> bridge passage\n\nbridge comment',
        undefined,
        undefined,
        undefined,
        undefined,
        intent
      )
    })

    expect(outcome).toBe('unknown')
    expect(observedOutcomes).toEqual(['unknown'])
    expect(mods.draftInputs.readMobileNativeChatDraftInputs(scope).annotations).toEqual([note])

    // When the bridge reports accepted, annotations ARE consumed.
    sendStructured.mockResolvedValueOnce('accepted')
    await act(async () => {
      outcome = await bridgeHandle!.sendWithOutcome(
        '> bridge passage\n\nbridge comment',
        undefined,
        undefined,
        undefined,
        undefined,
        intent
      )
    })
    expect(outcome).toBe('accepted')
    expect(observedOutcomes).toEqual(['unknown', 'accepted'])
    expect(mods.draftInputs.readMobileNativeChatDraftInputs(scope).annotations).toEqual([])

    act(() => renderer?.unmount())
  })
})
