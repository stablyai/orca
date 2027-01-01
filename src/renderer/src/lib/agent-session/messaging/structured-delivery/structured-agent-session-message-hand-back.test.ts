// @vitest-environment happy-dom
import type { JSONContent } from '@tiptap/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FILE_REFERENCE_NODE } from '@/store/native-chat/drafts/native-chat-prompt-document-text'
import {
  isNativeChatComposerDraftUnsaved,
  readNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { hydrateNativeChatComposerDrafts } from '@/store/native-chat/drafts/native-chat-composer-draft-load'
import { nativeChatComposerDraftWriteSettled } from '@/store/native-chat/drafts/native-chat-composer-draft-persistence'
import { JOURNAL_KEY } from '@/store/native-chat/drafts/native-chat-pane-draft-quota'
import { clearNativeChatComposerDraftsForTests } from '@/store/native-chat/drafts/native-chat-draft-reset'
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

describe('returnMessageToComposer', () => {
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
  it.each([
    ['before', false],
    ['after', true]
  ] as const)(
    'reports an unjournaled return %s hydration until the save is confirmed',
    async (_, hydrated) => {
      if (hydrated) {
        await hydrateNativeChatComposerDrafts()
      }
      const setItem = localStorage.setItem.bind(localStorage)
      const quota = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
        if (key === JOURNAL_KEY) {
          throw new DOMException('Storage quota exceeded', 'QuotaExceededError')
        }
        setItem(key, value)
      })
      try {
        const scope = 'agent-session:hand-back-quota'
        expect(
          returnMessageToComposer(scope, 'msg-4', [{ type: 'text', text: 'Recovered prompt' }])
        ).toBe(false)
        expect(readNativeChatComposerDraft(scope).text).toBe('Recovered prompt')
        expect(isNativeChatComposerDraftUnsaved(scope)).toBe(true)
        expect(await nativeChatComposerDraftWriteSettled(scope)).toBe(true)
        await hydrateNativeChatComposerDrafts()
        expect(isNativeChatComposerDraftUnsaved(scope)).toBe(false)
      } finally {
        quota.mockRestore()
      }
    }
  )
})
