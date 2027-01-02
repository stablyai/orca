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

describe('cross-window returned message merge', () => {
  const cleanups: (() => void)[] = []

  async function openWindow(storage: NativeChatComposerDraftStorage) {
    vi.resetModules()
    const [st, ld, store, persist, handBack, reset] = await Promise.all([
      import('@/store/native-chat/drafts/native-chat-composer-draft-storage'),
      import('@/store/native-chat/drafts/native-chat-composer-draft-load'),
      import('@/store/native-chat/drafts/native-chat-composer-draft-store'),
      import('@/store/native-chat/drafts/native-chat-composer-draft-persistence'),
      import('./structured-agent-session-message-hand-back'),
      import('@/store/native-chat/drafts/native-chat-draft-reset')
    ])
    st.setNativeChatComposerDraftStorageForTests(storage)
    await ld.nativeChatComposerDraftsLoaded()
    cleanups.push(() => reset.clearNativeChatComposerDraftsForTests())
    return { store, persist, handBack }
  }

  afterEach(() => {
    while (cleanups.length) {
      cleanups.pop()?.()
    }
    localStorage.clear()
  })

  it('merges returned text and images behind unsaved typing in another window once', async () => {
    const storage = createMemoryNativeChatComposerDraftStorage()
    const [winA, winB] = [await openWindow(storage), await openWindow(storage)]
    const scope = 'agent-session:cross-win-dirty'
    winB.store.updateNativeChatComposerDraft(
      scope,
      { text: 'unsaved typing', images: [{ id: 'img-b', path: '/tmp/b.png' }] },
      'deferred'
    )
    winA.handBack.handBackStructuredAgentSessionMessage(
      'cross-win-dirty',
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
    await winA.persist.nativeChatComposerDraftWritesSettled()
    const expected = 'unsaved typing\n\nfailed send\n[Image](orca-image:returned-msg-1-1)'
    await vi.waitFor(() => {
      expect(winB.store.readNativeChatComposerDraft(scope).text).toBe(expected)
    })
    winB.persist.flushNativeChatComposerDrafts()
    await winB.persist.nativeChatComposerDraftWritesSettled()
    await vi.waitFor(() => {
      expect(winA.store.readNativeChatComposerDraft(scope).text).toBe(expected)
    })
    expect(storage.drafts.get(scope)?.text).toBe(expected)
    expect(winB.store.readNativeChatComposerDraft(scope).images.map((i) => i.path)).toEqual([
      '/tmp/b.png',
      '/tmp/a.png'
    ])
  })

  it('keeps typing when a return races another window save or follows a refused save', async () => {
    const storage = createMemoryNativeChatComposerDraftStorage()
    const [winA, winB] = [await openWindow(storage), await openWindow(storage)]

    // Window B saved before Window A adopted it, then A returns.
    const scope1 = 'agent-session:cross-win-saved'
    winB.store.updateNativeChatComposerDraft(scope1, { text: 'saved B' }, 'immediate')
    winA.handBack.returnMessageToComposer(scope1, 'returned-r1', [
      { type: 'text', text: 'failed A1' }
    ])
    await winB.persist.nativeChatComposerDraftWritesSettled()
    await winA.persist.nativeChatComposerDraftWritesSettled()
    await vi.waitFor(() => {
      expect(winB.store.readNativeChatComposerDraft(scope1).text).toBe('saved B\n\nfailed A1')
      expect(winA.store.readNativeChatComposerDraft(scope1).text).toBe('saved B\n\nfailed A1')
    })

    // Window A commits first, then Window B's in-flight write lands over it before B hears A.
    const scope2 = 'agent-session:cross-win-overwrite'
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
    winB.store.updateNativeChatComposerDraft(scope2, { text: 'in-flight B' }, 'immediate')
    winA.handBack.returnMessageToComposer(scope2, 'returned-r2', [
      { type: 'text', text: 'failed A2' }
    ])
    await winA.persist.nativeChatComposerDraftWritesSettled()
    releaseB.resolve()
    await winB.persist.nativeChatComposerDraftWritesSettled()
    await vi.waitFor(() => {
      expect(winB.store.readNativeChatComposerDraft(scope2).text).toBe('in-flight B\n\nfailed A2')
      expect(winA.store.readNativeChatComposerDraft(scope2).text).toBe('in-flight B\n\nfailed A2')
    })

    // Storage refuses a save, accepts the next (or smaller) write, then a message returns: nothing typed is lost.
    const mem = createMemoryNativeChatComposerDraftStorage()
    const full = () => Promise.reject(new DOMException('full', 'QuotaExceededError'))
    const cap = (draft: unknown) => JSON.stringify(draft).length > 2000
    let refuseNext = false
    const winC = await openWindow({
      loadAll: mem.loadAll,
      read: mem.read,
      remove: mem.remove,
      write: (k, d, r) => {
        if (refuseNext) {
          refuseNext = false
          return full()
        }
        return cap(d) ? full() : mem.write(k, d, r)
      },
      update: (k, a, rt, r) => {
        const next = a(mem.drafts.get(k), new Map(), new Set())
        return next && cap(next) ? full() : mem.update(k, () => next, rt, r)
      }
    })
    const big = 'W'.repeat(5000)
    winC.store.updateNativeChatComposerDraft('agent-session:full', { text: 'short' }, 'immediate')
    await winC.persist.nativeChatComposerDraftWritesSettled()
    winC.store.updateNativeChatComposerDraft(
      'agent-session:full',
      { text: `short ${big}` },
      'immediate'
    )
    await winC.persist.nativeChatComposerDraftWritesSettled()
    winC.handBack.returnMessageToComposer('agent-session:full', 'returned-full', [
      { type: 'text', text: 'BACK' }
    ])
    await winC.persist.nativeChatComposerDraftWritesSettled()
    expect(winC.store.readNativeChatComposerDraft('agent-session:full').text).toBe(
      `short ${big}\n\nBACK`
    )

    refuseNext = true
    winC.store.updateNativeChatComposerDraft('agent-session:retry', { text: 'first' }, 'immediate')
    await winC.persist.nativeChatComposerDraftWritesSettled()
    winC.store.updateNativeChatComposerDraft(
      'agent-session:retry',
      { text: 'first second' },
      'immediate'
    )
    await winC.persist.nativeChatComposerDraftWritesSettled()
    winC.handBack.returnMessageToComposer('agent-session:retry', 'returned-retry', [
      { type: 'text', text: 'BACK' }
    ])
    await winC.persist.nativeChatComposerDraftWritesSettled()
    expect(winC.store.readNativeChatComposerDraft('agent-session:retry').text).toBe(
      'first second\n\nBACK'
    )
  })
})
