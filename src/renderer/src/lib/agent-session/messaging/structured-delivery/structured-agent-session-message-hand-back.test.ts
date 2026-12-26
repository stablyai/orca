// @vitest-environment happy-dom
import type { JSONContent } from '@tiptap/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { FILE_REFERENCE_NODE } from '@/store/native-chat/drafts/native-chat-prompt-document-text'
import { readNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from '@/store/native-chat/drafts/native-chat-draft-reset'
import {
  getNativeChatAnnotationsStore,
  prepareNativeChatAnnotatedMessage
} from '@/store/native-chat/annotations/native-chat-annotations-store'
import {
  handBackStructuredAgentSessionMessage,
  returnMessageToComposer
} from './structured-agent-session-message-hand-back'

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

it('restores only the draft belonging to the returned annotation receipt', () => {
  const sessionId = 'annotated-session'
  const scope = JSON.stringify(['structured', { kind: 'local' }, sessionId])
  const store = getNativeChatAnnotationsStore(scope)
  const note = store.add(
    { messageId: 'reply', quote: 'Greeting.', startOffset: 0 },
    'Explain this.'
  )
  const prepared = prepareNativeChatAnnotatedMessage(scope, 'Original text.')
  expect(prepared.reserve('annotated-send')).toBe(true)
  expect(
    handBackStructuredAgentSessionMessage(
      sessionId,
      'annotated-send',
      {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: prepared.text }]
      },
      undefined,
      undefined,
      undefined,
      scope
    )
  ).toBe(true)
  expect(readNativeChatComposerDraft('agent-session:annotated-session').text).toBe('Original text.')
  expect(store.getSnapshot().notes).toEqual([note])
})
