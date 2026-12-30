// @vitest-environment happy-dom
import type { JSONContent } from '@tiptap/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { FILE_REFERENCE_NODE } from '@/store/native-chat/drafts/native-chat-prompt-document-text'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from '@/store/native-chat/drafts/native-chat-draft-reset'
import { botItemSendFields, ITEM_NODE } from '@/components/native-chat/bot-items/bot-item-reference'
import { handBack, handBackRefused } from './structured-agent-session-send-runtime'
import { takeStructuredAgentSessionSendSlot } from './structured-agent-session-send-slot'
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

describe('returned chat drafts', () => {
  beforeEach(() => {
    localStorage.clear()
    clearNativeChatComposerDraftsForTests()
  })

  const first = { number: 1, uid: '11111111-1234-4234-8234-111111111111' }
  const second = { number: 2, uid: '22222222-1234-4234-8234-222222222222' }
  const owner = 'local\u0000bot'
  const one = { type: ITEM_NODE, attrs: { ...first, owner, token: 'Item #1', title: 'Export' } }
  const two = { type: ITEM_NODE, attrs: { ...second, owner, token: 'Item #2', title: 'Import' } }
  const doc = (...content: JSONContent[]) => ({
    type: 'doc',
    content: [{ type: 'paragraph', content }]
  })

  it('keeps both questions when a new draft already references an item from a refused send', () => {
    const scope = 'agent-session:overlap'
    const submitted = {
      text: 'First Item #1 Item #2',
      document: doc({ type: 'text', text: 'First ' }, one, { type: 'text', text: ' ' }, two),
      images: []
    }
    const entry = takeStructuredAgentSessionSendSlot({
      sessionId: 'overlap',
      text: submitted.text,
      ...botItemSendFields([first, second], scope, submitted, () => {})
    })
    const newer = { ...one, attrs: { ...one.attrs, title: 'Export CSV' } }
    updateNativeChatComposerDraft(
      scope,
      {
        text: 'Next Item #1',
        document: doc({ type: 'text', text: 'Next ' }, newer)
      },
      'immediate'
    )
    handBack(entry!, null)
    const draft = readNativeChatComposerDraft(scope)
    expect(draft.text).toBe('Next Item #1\n\nFirst Item #2')
    expect(draft.document?.content?.flatMap((p) => p.content ?? [])).toEqual([
      { type: 'text', text: 'Next ' },
      newer,
      { type: 'text', text: 'First ' },
      two
    ])
  })

  it('returns the expired image as a placeholder alongside the item and valid image', () => {
    const scope = 'agent-session:expired'
    const uploadId = 'aaaaaaaa-1234-4234-8234-aaaaaaaaaaaa'
    const valid = { id: 'keep', path: '/host/keep.png', connectionId: 'ssh' }
    const submitted = {
      text: 'Item #1',
      document: doc(one),
      images: [valid, { id: 'lost', path: `/host/agent-session-attachments/${uploadId}/lost.png` }]
    }
    const entry = takeStructuredAgentSessionSendSlot({
      sessionId: 'expired',
      text: submitted.text,
      attachments: submitted.images.map(({ path }) => ({ path, previewUri: '' })),
      ...botItemSendFields([first], scope, submitted, () => {})
    })
    handBackRefused(entry!, {
      kind: 'refused',
      code: 'agent_session_operation_invalid',
      details: { reason: 'attachmentExpired', expiredAttachments: [{ uploadId, name: 'lost.png' }] }
    })
    const draft = readNativeChatComposerDraft(scope)
    expect(draft.document).toEqual(doc(one))
    expect(draft.images).toEqual([valid, { id: 'lost', path: '', unavailableName: 'lost.png' }])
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
