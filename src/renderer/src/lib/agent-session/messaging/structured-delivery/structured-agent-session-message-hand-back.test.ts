// @vitest-environment happy-dom
import type { JSONContent } from '@tiptap/react'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  FILE_REFERENCE_NODE,
  SKILL_NODE
} from '@/store/native-chat/drafts/native-chat-prompt-document-text'
import { returnBotItemHeldAnswer } from '@/components/bots/items/questions/bot-item-held-answers'
import { readNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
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

  it('re-seeds held-answer slash pills after CJK while leaving ASCII paths plain', () => {
    const review = { name: 'review', path: '/skills/review/SKILL.md' }
    const cjk = { name: '审查', path: '/skills/cjk/SKILL.md' }
    const words = '请看src/review，帮我/review，𠮷/review，助けて/审查確認'
    expect(
      returnBotItemHeldAnswer('bot-item-comment:held-cjk-skill', {
        words,
        images: [],
        skills: [review, cjk]
      })
    ).toBe(true)

    const draft = readNativeChatComposerDraft('bot-item-comment:held-cjk-skill')
    expect(draft.text).toBe(words)
    expect(draft.document?.content?.[0]?.content).toEqual([
      { type: 'text', text: '请看src/review，帮我' },
      { type: SKILL_NODE, attrs: { token: '/review', path: review.path } },
      { type: 'text', text: '，𠮷' },
      { type: SKILL_NODE, attrs: { token: '/review', path: review.path } },
      { type: 'text', text: '，助けて' },
      { type: SKILL_NODE, attrs: { token: '/审查', path: cjk.path } },
      { type: 'text', text: '確認' }
    ])
  })
})
