// @vitest-environment happy-dom
import type { JSONContent } from '@tiptap/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FILE_REFERENCE_NODE } from '@/store/native-chat/drafts/native-chat-prompt-document-text'
import { readNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from '@/store/native-chat/drafts/native-chat-draft-reset'
import {
  createMemoryNativeChatComposerDraftStorage,
  type NativeChatComposerDraftStorage
} from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import { returnMessageToComposer } from './structured-agent-session-message-hand-back'

function collectFileChips(node: JSONContent | undefined): { path?: string; token?: string }[] {
  if (!node) {
    return []
  }
  const chips: { path?: string; token?: string }[] = []
  if (node.type === FILE_REFERENCE_NODE) {
    chips.push({
      path: typeof node.attrs?.path === 'string' ? node.attrs.path : undefined,
      token: typeof node.attrs?.token === 'string' ? node.attrs.token : undefined
    })
  }
  for (const child of node.content ?? []) {
    chips.push(...collectFileChips(child))
  }
  return chips
}

describe('returnMessageToComposer file chip restoration', () => {
  beforeEach(() => {
    localStorage.clear()
    clearNativeChatComposerDraftsForTests()
  })

  it('restores only the non-code occurrence when the same path appears inside and outside a fence or inline code span', () => {
    const text = '```\n@/tmp/report.pdf\n```\n@/tmp/report.pdf\n`@/tmp/inline.pdf` @/tmp/inline.pdf'
    expect(
      returnMessageToComposer('agent-session:hand-back-same-path', 'msg-3', [
        { type: 'text', text }
      ])
    ).toBe(true)

    const draft = readNativeChatComposerDraft('agent-session:hand-back-same-path')
    expect(draft.text).toBe(text)
    expect(collectFileChips(draft.document)).toEqual([
      { path: '/tmp/report.pdf', token: '@/tmp/report.pdf' },
      { path: '/tmp/inline.pdf', token: '@/tmp/inline.pdf' }
    ])
    const paragraphs = draft.document?.content ?? []
    expect(paragraphs[1]?.content).toEqual([{ type: 'text', text: '@/tmp/report.pdf' }])
    expect(paragraphs[3]?.content).toEqual([
      { type: FILE_REFERENCE_NODE, attrs: { token: '@/tmp/report.pdf', path: '/tmp/report.pdf' } }
    ])
    expect(paragraphs[4]?.content).toEqual([
      { type: 'text', text: '`@/tmp/inline.pdf` ' },
      { type: FILE_REFERENCE_NODE, attrs: { token: '@/tmp/inline.pdf', path: '/tmp/inline.pdf' } }
    ])
  })
})

async function createDraftWindow(storage: NativeChatComposerDraftStorage) {
  vi.resetModules()
  const storageMod = await import('@/store/native-chat/drafts/native-chat-composer-draft-storage')
  const loadMod = await import('@/store/native-chat/drafts/native-chat-composer-draft-load')
  const storeMod = await import('@/store/native-chat/drafts/native-chat-composer-draft-store')
  const persistMod =
    await import('@/store/native-chat/drafts/native-chat-composer-draft-persistence')
  const memMod = await import('@/store/native-chat/drafts/native-chat-composer-draft-memory')
  const handBackMod = await import('./structured-agent-session-message-hand-back')
  const resetMod = await import('@/store/native-chat/drafts/native-chat-draft-reset')
  storageMod.setNativeChatComposerDraftStorageForTests(storage)
  await loadMod.nativeChatComposerDraftsLoaded()
  return { storeMod, persistMod, memMod, handBackMod, resetMod }
}

const settleBroadcast = () => new Promise((resolve) => setTimeout(resolve, 25))

describe('cross-window returned message merge', () => {
  const cleanups: (() => void)[] = []

  afterEach(() => {
    while (cleanups.length) {
      cleanups.pop()?.()
    }
    localStorage.clear()
  })

  it('merges returned text and images behind unsaved typing in another window once', async () => {
    const storage = createMemoryNativeChatComposerDraftStorage()
    const winA = await createDraftWindow(storage)
    const winB = await createDraftWindow(storage)
    cleanups.push(
      () => winA.resetMod.clearNativeChatComposerDraftsForTests(),
      () => winB.resetMod.clearNativeChatComposerDraftsForTests()
    )

    const sessionId = 'cross-win-dirty'
    const scope = `agent-session:${sessionId}`
    winB.storeMod.updateNativeChatComposerDraft(
      scope,
      { text: 'unsaved typing', images: [{ id: 'img-b', path: '/tmp/b.png' }] },
      'deferred'
    )
    winA.handBackMod.handBackStructuredAgentSessionMessage(
      sessionId,
      'msg-1',
      {
        kind: 'message',
        role: 'user',
        blocks: [
          { type: 'text', text: 'failed send\n[Image #1]' },
          { type: 'image-ref', path: '/tmp/a.png' }
        ]
      },
      [null],
      undefined,
      { independent: false }
    )
    await winA.persistMod.nativeChatComposerDraftWritesSettled()
    await settleBroadcast()
    winB.persistMod.flushNativeChatComposerDrafts()
    await winB.persistMod.nativeChatComposerDraftWritesSettled()
    await settleBroadcast()

    const expectedText = 'unsaved typing\n\nfailed send\n[Image](orca-image:returned-msg-1-1)'
    const expectedPaths = ['/tmp/b.png', '/tmp/a.png']
    expect(winB.storeMod.readNativeChatComposerDraft(scope).text).toBe(expectedText)
    expect(winA.storeMod.readNativeChatComposerDraft(scope).text).toBe(expectedText)
    expect(storage.drafts.get(scope)?.text).toBe(expectedText)
    expect(winB.storeMod.readNativeChatComposerDraft(scope).images.map((i) => i.path)).toEqual(
      expectedPaths
    )
    expect(storage.drafts.get(scope)?.images.map((i) => i.path)).toEqual(expectedPaths)

    // Two identical independent returns both land behind unsaved typing without duplicating.
    const dupSession = 'cross-win-dup'
    const dupScope = `agent-session:${dupSession}`
    winB.storeMod.updateNativeChatComposerDraft(dupScope, { text: 'later' }, 'deferred')
    for (const id of ['dup-1', 'dup-2']) {
      winA.handBackMod.handBackStructuredAgentSessionMessage(
        dupSession,
        id,
        { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'yes' }] },
        undefined,
        undefined,
        { independent: true }
      )
    }
    await winA.persistMod.nativeChatComposerDraftWritesSettled()
    await settleBroadcast()
    winB.persistMod.flushNativeChatComposerDrafts()
    await winB.persistMod.nativeChatComposerDraftWritesSettled()
    await settleBroadcast()
    expect(winB.storeMod.readNativeChatComposerDraft(dupScope).text).toBe('later\n\nyes\n\nyes')
    expect(winA.storeMod.readNativeChatComposerDraft(dupScope).text).toBe('later\n\nyes\n\nyes')
    expect(storage.drafts.get(dupScope)?.text).toBe('later\n\nyes\n\nyes')
  })

  it('preserves both texts when a return races with a concurrent or already-flushed save in another window', async () => {
    const storage = createMemoryNativeChatComposerDraftStorage()
    const winA = await createDraftWindow(storage)
    const winB = await createDraftWindow(storage)
    cleanups.push(
      () => winA.resetMod.clearNativeChatComposerDraftsForTests(),
      () => winB.resetMod.clearNativeChatComposerDraftsForTests()
    )

    // Race A: Window B already saved before Window A adopted it, then A returns.
    const s1 = 'cross-win-saved-before-return'
    const scope1 = `agent-session:${s1}`
    winB.storeMod.updateNativeChatComposerDraft(scope1, { text: 'saved B' }, 'immediate')
    winA.handBackMod.handBackStructuredAgentSessionMessage(
      s1,
      'msg-r1',
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'failed A1' }] },
      undefined,
      undefined,
      { independent: false }
    )
    await winB.persistMod.nativeChatComposerDraftWritesSettled()
    await winA.persistMod.nativeChatComposerDraftWritesSettled()
    await settleBroadcast()
    expect(winB.storeMod.readNativeChatComposerDraft(scope1).text).toBe('saved B\n\nfailed A1')
    expect(winA.storeMod.readNativeChatComposerDraft(scope1).text).toBe('saved B\n\nfailed A1')
    expect(storage.drafts.get(scope1)?.text).toBe('saved B\n\nfailed A1')

    // Race B: Window A commits first, then Window B's in-flight write commits over it before B hears A.
    const s2 = 'cross-win-overwrite-race'
    const scope2 = `agent-session:${s2}`
    const releaseB = Promise.withResolvers<void>()
    const realWrite = storage.write.bind(storage)
    let heldB = false
    storage.write = async (...args) => {
      if (!heldB && args[0] === scope2) {
        heldB = true
        await releaseB.promise
      }
      return realWrite(...args)
    }
    winB.storeMod.updateNativeChatComposerDraft(scope2, { text: 'in-flight B' }, 'immediate')
    winA.handBackMod.handBackStructuredAgentSessionMessage(
      s2,
      'msg-r2',
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'failed A2' }] },
      undefined,
      undefined,
      { independent: false }
    )
    await winA.persistMod.nativeChatComposerDraftWritesSettled()
    releaseB.resolve()
    await winB.persistMod.nativeChatComposerDraftWritesSettled()
    await settleBroadcast()
    await winB.persistMod.nativeChatComposerDraftWritesSettled()
    await settleBroadcast()
    expect(winB.storeMod.readNativeChatComposerDraft(scope2).text).toBe('in-flight B\n\nfailed A2')
    expect(winA.storeMod.readNativeChatComposerDraft(scope2).text).toBe('in-flight B\n\nfailed A2')
    expect(storage.drafts.get(scope2)?.text).toBe('in-flight B\n\nfailed A2')
  })
})
