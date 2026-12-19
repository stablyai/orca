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
const memoryStorage = vi.hoisted(() => ({
  getItem: async (key: string) => backingMap.get(key) ?? null,
  setItem: async (key: string, value: string) => {
    backingMap.set(key, value)
  },
  removeItem: async (key: string) => {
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
    offlineSends,
    bridge,
    annotations
  }
}

afterEach(async () => {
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

    const annotationsDeviceKey =
      first.annotationsPersistence.mobileNativeChatAnnotationsDeviceKey(worktreeId)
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
