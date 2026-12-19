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
import { resetDurableDraftRowsForTests } from '../../../../drafts/durable-draft-rows'
import type {
  MobileNativeChatSendIntent,
  MobileNativeChatSendOutcome
} from '../delivery/mobile-native-chat-send'

const backingMap = vi.hoisted(() => new Map<string, string>())
const storageFault = vi.hoisted((): { removeMode: 'ok' | 'stale' | 'reject' } => ({
  removeMode: 'ok'
}))
const memoryStorage = vi.hoisted(() => ({
  getItem: async (key: string) => backingMap.get(key) ?? null,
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
  const savedDrafts = await import('../drafts/mobile-native-chat-saved-drafts')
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
    savedDrafts,
    inFlight,
    inFlightAnnotations,
    offlineSends,
    bridge,
    annotations
  }
}

afterEach(async () => {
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

    const first = await bootFreshSessionModules()
    await first.draftPersistence.loadMobileNativeChatDrafts(hostId, worktreeId)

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
    const second = await bootFreshSessionModules()
    await second.draftPersistence.loadMobileNativeChatDrafts(hostId, worktreeId)
    expect(second.draftStore.readMobileNativeChatDraftText(tabB)).toContain('tab-b-draft')
    expect(second.draftStore.readMobileNativeChatDraftText(tabC)).toContain('tab-c-draft')
    expect(second.draftInputs.readMobileNativeChatDraftInputs(tabA).annotations.length).toBe(6)
  })

  it('survives a downgrade where an older client rewrites the main draft row without knowing about annotations', async () => {
    const hostId = 'host-downgrade'
    const worktreeId = 'wt-downgrade'
    const pureTab = `${hostId}\0${worktreeId}\0tab-pure`
    const mixedTab = `${hostId}\0${worktreeId}\0tab-mixed`

    const first = await bootFreshSessionModules()
    await first.draftPersistence.loadMobileNativeChatDrafts(hostId, worktreeId)

    first.draftAnnotations.addMobileNativeChatDraftAnnotation(pureTab, {
      quote: 'pure quote',
      comment: 'pure comment',
      now: 100
    })
    first.draftStore.setMobileNativeChatDraftText(mixedTab, 'mixed prose')
    first.draftAnnotations.addMobileNativeChatDraftAnnotation(mixedTab, {
      quote: 'mixed quote',
      comment: 'mixed comment',
      now: 200
    })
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

    const notePure = first.draftAnnotations.addMobileNativeChatDraftAnnotation(pureTab, {
      quote: 'ios passage',
      comment: 'ios note',
      now: 10
    })!
    const noteInFlight = first.draftAnnotations.addMobileNativeChatDraftAnnotation(inFlightTab, {
      quote: 'in-flight passage',
      comment: 'in-flight note',
      now: 20
    })!

    const sendId = first.inFlight.beginMobileNativeChatInFlightSend(
      {
        draftKey: inFlightTab,
        draftDestination: first.draftInputs.mobileNativeChatDraftDestination(inFlightTab),
        draftEditGeneration: 0,
        pendingKey: null,
        normalizedText: 'raw prose\n\n> in-flight passage\n\nin-flight note',
        boundary: { afterMessageId: null, afterMessageTimestamp: null },
        sentAt: 50
      },
      'structured',
      'raw prose\n\n> in-flight passage\n\nin-flight note',
      {
        intent: {
          annotations: { items: [noteInFlight], composerText: 'raw prose' }
        }
      }
    )!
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

  it('retries legacy key cleanup after a stale read-back or rejected delete so cleared notes never resurrect on cold restart', async () => {
    for (const faultMode of ['stale', 'reject'] as const) {
      await memoryStorage.clear()
      const { store, tables } = createInMemoryDeviceStore()
      const hostId = `host-mig-${faultMode}`
      const worktreeId = `wt-mig-${faultMode}`
      const scope = `${hostId}\0${worktreeId}\0tab-1`

      // Seed legacy fallback slot first (no device store).
      const legacyBoot = await bootFreshSessionModules(null)
      await legacyBoot.draftPersistence.loadMobileNativeChatDrafts(hostId, worktreeId)
      legacyBoot.draftAnnotations.addMobileNativeChatDraftAnnotation(scope, {
        quote: 'legacy quote',
        comment: 'legacy comment',
        now: 100
      })
      await legacyBoot.draftPersistence.flushMobileNativeChatDraftSave(scope)
      const legacyKey = legacyBoot.annotationsPersistence.mobileNativeChatAnnotationsLegacyKey(
        hostId,
        worktreeId
      )
      expect(await memoryStorage.getItem(legacyKey)).not.toBeNull()

      // Switch to device store while legacy delete fails (stale read-back or reject).
      storageFault.removeMode = faultMode
      const migrated = await bootFreshSessionModules(store)
      await migrated.draftPersistence.loadMobileNativeChatDrafts(hostId, worktreeId)
      expect(migrated.draftInputs.readMobileNativeChatDraftInputs(scope).annotations).toHaveLength(
        1
      )
      expect(await memoryStorage.getItem(legacyKey)).not.toBeNull()

      // Storage recovers; clearing annotations retries deleting the stale legacy key too.
      storageFault.removeMode = 'ok'
      migrated.draftAnnotations.clearMobileNativeChatDraftAnnotations(scope)
      await migrated.draftPersistence.flushMobileNativeChatDraftSave(scope)
      expect(await memoryStorage.getItem(legacyKey)).toBeNull()
      const deviceKey = migrated.annotationsPersistence.mobileNativeChatAnnotationsDeviceKey(
        hostId,
        worktreeId
      )
      expect(tables.draft.has(deviceKey)).toBe(false)

      // Cold restart confirms cleared legacy annotation does not resurrect.
      const restarted = await bootFreshSessionModules(store)
      await restarted.draftPersistence.loadMobileNativeChatDrafts(hostId, worktreeId)
      expect(restarted.draftInputs.readMobileNativeChatDraftInputs(scope).annotations).toEqual([])
    }
  })

  it('isolates device-store annotation rows across hosts that share the same worktreeId', async () => {
    const { store, tables } = createInMemoryDeviceStore()
    const worktreeId = 'wt-shared'
    const scopeA = `host-a\0${worktreeId}\0tab-1`
    const scopeB = `host-b\0${worktreeId}\0tab-1`

    const first = await bootFreshSessionModules(store)
    await first.draftPersistence.loadMobileNativeChatDrafts('host-a', worktreeId)
    await first.draftPersistence.loadMobileNativeChatDrafts('host-b', worktreeId)

    const keyA = first.annotationsPersistence.mobileNativeChatAnnotationsDeviceKey(
      'host-a',
      worktreeId
    )
    const keyB = first.annotationsPersistence.mobileNativeChatAnnotationsDeviceKey(
      'host-b',
      worktreeId
    )
    expect(keyA).not.toBe(keyB)

    first.draftAnnotations.addMobileNativeChatDraftAnnotation(scopeA, {
      quote: 'host A quote',
      comment: 'host A comment',
      now: 10
    })
    first.draftAnnotations.addMobileNativeChatDraftAnnotation(scopeB, {
      quote: 'host B quote',
      comment: 'host B comment',
      now: 20
    })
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
    const note = mods.draftAnnotations.addMobileNativeChatDraftAnnotation(scope, {
      quote: 'selected passage',
      comment: 'initial review note',
      now: 100
    })!
    const composed = mods.annotations.composeAnnotatedMessageText('', [note])
    const sendId = mods.inFlight.beginMobileNativeChatInFlightSend(
      {
        draftKey: scope,
        draftDestination: mods.draftInputs.mobileNativeChatDraftDestination(scope),
        draftEditGeneration: 0,
        pendingKey: null,
        normalizedText: composed,
        boundary: { afterMessageId: null, afterMessageTimestamp: null },
        sentAt: 100
      },
      'structured',
      composed,
      {
        intent: {
          targetSelection: { agent: 'codex', options: { model: 'gpt-6.3-astra' } },
          annotations: { items: [note], composerText: '' }
        }
      }
    )!
    // Consume annotations as if send left the tray before returning.
    mods.draftAnnotations.consumeMobileNativeChatDraftAnnotations(scope, [note])
    expect(mods.draftInputs.readMobileNativeChatDraftInputs(scope).annotations).toHaveLength(0)

    mods.draftStore.returnMobileNativeChatInFlightSend(sendId)

    // Pure-annotation send restores to the tray (editable/deletable) and adds zero duplicate cards to offline queue.
    expect(mods.offlineSends.readMobileNativeChatOfflineSends(scope)).toHaveLength(0)
    expect(mods.draftInputs.readMobileNativeChatDraftInputs(scope).annotations).toEqual([note])

    // Editing and deleting in tray works normally, and resending produces exactly one message.
    mods.draftAnnotations.updateMobileNativeChatDraftAnnotationItem(
      scope,
      note.id,
      'edited note',
      200
    )
    expect(mods.draftInputs.readMobileNativeChatDraftInputs(scope).annotations[0]?.comment).toBe(
      'edited note'
    )
    mods.draftAnnotations.removeMobileNativeChatDraftAnnotationItem(scope, note.id)
    expect(mods.draftInputs.readMobileNativeChatDraftInputs(scope).annotations).toHaveLength(0)
  })

  it('restores text+annotation targetSelection send to tray and queues only raw composerText without annotation Markdown', async () => {
    const scope = 'host\0wt\0tab-target-mixed'
    const mods = await bootFreshSessionModules()
    const note = mods.draftAnnotations.addMobileNativeChatDraftAnnotation(scope, {
      quote: 'migration step',
      comment: 'confirm rollback path',
      now: 100
    })!
    const composerText = 'Please address this before merging:'
    const composed = mods.annotations.composeAnnotatedMessageText(composerText, [note])
    const sendId = mods.inFlight.beginMobileNativeChatInFlightSend(
      {
        draftKey: scope,
        draftDestination: mods.draftInputs.mobileNativeChatDraftDestination(scope),
        draftEditGeneration: 0,
        pendingKey: null,
        normalizedText: composed,
        boundary: { afterMessageId: null, afterMessageTimestamp: null },
        sentAt: 100
      },
      'structured',
      composed,
      {
        intent: {
          targetSelection: { agent: 'codex' },
          annotations: { items: [note], composerText }
        }
      }
    )!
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
    const a1 = mods.draftAnnotations.addMobileNativeChatDraftAnnotation(scope, {
      quote: 'first quote',
      comment: 'first comment',
      now: 100
    })!
    const a2 = mods.draftAnnotations.addMobileNativeChatDraftAnnotation(scope, {
      quote: 'second quote',
      comment: 'second comment',
      now: 200
    })!

    // User deletes a1 while send carrying [a1, a2] is in flight.
    mods.draftAnnotations.removeMobileNativeChatDraftAnnotationItem(scope, a1.id)
    expect(mods.draftInputs.readMobileNativeChatDraftInputs(scope).annotations).toEqual([a2])

    // Send is rejected and attempts to restore [a1, a2] -> a1 stays deleted, a2 remains intact.
    mods.draftAnnotations.restoreMobileNativeChatDraftAnnotations(scope, [a1, a2])
    expect(mods.draftInputs.readMobileNativeChatDraftInputs(scope).annotations).toEqual([a2])

    // Now user clears all annotations while another send carrying [a2] is in flight -> a2 stays deleted on return.
    mods.draftAnnotations.clearMobileNativeChatDraftAnnotations(scope)
    expect(mods.draftInputs.readMobileNativeChatDraftInputs(scope).annotations).toEqual([])
    mods.draftAnnotations.restoreMobileNativeChatDraftAnnotations(scope, [a2])
    expect(mods.draftInputs.readMobileNativeChatDraftInputs(scope).annotations).toEqual([])
  })

  it('prunes deleted or cleared annotations from persisted in-flight metadata so cold-restart return never resurrects them', async () => {
    const { store } = createInMemoryDeviceStore()
    const hostId = 'host-prune'
    const worktreeId = 'wt-prune'
    const partialScope = `${hostId}\0${worktreeId}\0tab-partial`
    const clearedScope = `${hostId}\0${worktreeId}\0tab-cleared`

    const first = await bootFreshSessionModules(store)
    await first.draftPersistence.loadMobileNativeChatDrafts(hostId, worktreeId)

    const a1 = first.draftAnnotations.addMobileNativeChatDraftAnnotation(partialScope, {
      quote: 'drop me',
      comment: 'deleted mid-send',
      now: 10
    })!
    const a2 = first.draftAnnotations.addMobileNativeChatDraftAnnotation(partialScope, {
      quote: 'keep me',
      comment: 'survives mid-send',
      now: 20
    })!
    const partialText = first.annotations.composeAnnotatedMessageText('partial prose', [a1, a2])
    const partialSendId = first.inFlight.beginMobileNativeChatInFlightSend(
      {
        draftKey: partialScope,
        draftDestination: first.draftInputs.mobileNativeChatDraftDestination(partialScope),
        draftEditGeneration: 0,
        pendingKey: null,
        normalizedText: partialText,
        boundary: { afterMessageId: null, afterMessageTimestamp: null },
        sentAt: 30
      },
      'structured',
      partialText,
      { intent: { annotations: { items: [a1, a2], composerText: 'partial prose' } } }
    )!

    const c1 = first.draftAnnotations.addMobileNativeChatDraftAnnotation(clearedScope, {
      quote: 'clear one',
      comment: 'cleared all mid-send',
      now: 40
    })!
    const clearedText = first.annotations.composeAnnotatedMessageText('raw prose only', [c1])
    const clearedSendId = first.inFlight.beginMobileNativeChatInFlightSend(
      {
        draftKey: clearedScope,
        draftDestination: first.draftInputs.mobileNativeChatDraftDestination(clearedScope),
        draftEditGeneration: 0,
        pendingKey: null,
        normalizedText: clearedText,
        boundary: { afterMessageId: null, afterMessageTimestamp: null },
        sentAt: 50
      },
      'structured',
      clearedText,
      { intent: { annotations: { items: [c1], composerText: 'raw prose only' } } }
    )!

    // Delete single annotation from partialScope and Clear all on clearedScope while both sends are unsettled.
    first.draftAnnotations.removeMobileNativeChatDraftAnnotationItem(partialScope, a1.id)
    first.draftAnnotations.clearMobileNativeChatDraftAnnotations(clearedScope)
    await first.draftPersistence.flushMobileNativeChatDraftSave(partialScope)
    await first.draftPersistence.flushMobileNativeChatDraftSave(clearedScope)

    // Cold restart and return both unsettled sends.
    const restarted = await bootFreshSessionModules(store)
    await restarted.draftPersistence.loadMobileNativeChatDrafts(hostId, worktreeId)

    restarted.draftStore.returnMobileNativeChatInFlightSend(partialSendId)
    expect(restarted.draftStore.readMobileNativeChatDraftText(partialScope)).toBe('partial prose')
    expect(restarted.draftInputs.readMobileNativeChatDraftInputs(partialScope).annotations).toEqual(
      [a2]
    )

    restarted.draftStore.returnMobileNativeChatInFlightSend(clearedSendId)
    expect(restarted.draftStore.readMobileNativeChatDraftText(clearedScope)).toBe('raw prose only')
    expect(restarted.draftInputs.readMobileNativeChatDraftInputs(clearedScope).annotations).toEqual(
      []
    )
  })

  it('never evicts tombstones for an unsettled 257-annotation send on Clear all', async () => {
    const scope = 'host\0wt\0tab-257'
    const mods = await bootFreshSessionModules()
    const notes = Array.from({ length: 257 }, (_, idx) =>
      mods.draftAnnotations.addMobileNativeChatDraftAnnotation(scope, {
        quote: `quote-${idx}`,
        comment: `comment-${idx}`,
        now: 1_000 + idx
      })!
    )
    expect(notes).toHaveLength(257)
    const composed = mods.annotations.composeAnnotatedMessageText('', notes)
    const sendId = mods.inFlight.beginMobileNativeChatInFlightSend(
      {
        draftKey: scope,
        draftDestination: mods.draftInputs.mobileNativeChatDraftDestination(scope),
        draftEditGeneration: 0,
        pendingKey: null,
        normalizedText: composed,
        boundary: { afterMessageId: null, afterMessageTimestamp: null },
        sentAt: 2_000
      },
      'structured',
      composed,
      { intent: { annotations: { items: notes, composerText: '' } } }
    )!

    mods.draftAnnotations.clearMobileNativeChatDraftAnnotations(scope)
    expect(mods.draftInputs.readMobileNativeChatDraftInputs(scope).annotations).toEqual([])

    // Restoring all 257 notes from a send closure (before settlement) resurrects 0 notes — not even #1.
    mods.draftAnnotations.restoreMobileNativeChatDraftAnnotations(scope, notes)
    expect(mods.draftInputs.readMobileNativeChatDraftInputs(scope).annotations).toEqual([])

    mods.inFlight.settleMobileNativeChatInFlightSend(sendId, 'kept')
  })

  it('skips late async in-flight annotation hydration for already-settled sends and cleans orphan storage', async () => {
    const { store, tables } = createInMemoryDeviceStore()
    const hostId = 'host-late'
    const worktreeId = 'wt-late'
    const scope = `${hostId}\0${worktreeId}\0tab-late`

    const first = await bootFreshSessionModules(store)
    await first.draftPersistence.loadMobileNativeChatDrafts(hostId, worktreeId)
    const note = first.draftAnnotations.addMobileNativeChatDraftAnnotation(scope, {
      quote: 'late hydration quote',
      comment: 'late hydration note',
      now: 100
    })!
    const text = first.annotations.composeAnnotatedMessageText('', [note])
    const sendId = first.inFlight.beginMobileNativeChatInFlightSend(
      {
        draftKey: scope,
        draftDestination: first.draftInputs.mobileNativeChatDraftDestination(scope),
        draftEditGeneration: 0,
        pendingKey: null,
        normalizedText: text,
        boundary: { afterMessageId: null, afterMessageTimestamp: null },
        sentAt: 100
      },
      'structured',
      text,
      { intent: { annotations: { items: [note], composerText: '' } } }
    )!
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
    const note = mods.draftAnnotations.addMobileNativeChatDraftAnnotation(scope, {
      quote: 'bridge passage',
      comment: 'bridge comment',
      now: 100
    })!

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
