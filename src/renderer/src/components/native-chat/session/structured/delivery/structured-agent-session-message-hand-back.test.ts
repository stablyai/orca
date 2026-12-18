// @vitest-environment happy-dom
import {
  conversationReferenceToken,
  conversationReferenceUri,
  withConversationReferenceInstructions
} from '../../../../../../../shared/conversation-reference'
import type { JSONContent } from '@tiptap/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { FILE_REFERENCE_NODE } from '../../../composer/editor/native-chat-prompt-document-text'
import { readNativeChatComposerDraft } from '../../../drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from '../../../drafts/native-chat-draft-reset'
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

  it('restores outside file references as chips while excluding fenced code references', () => {
    const fencedBlocks = Array.from(
      { length: 2000 },
      (_, index) => `\`\`\`ts\nimport x${index} from '@/code/ignored-${index}.ts'\n\`\`\``
    ).join('\n')
    const text = `${fencedBlocks}\nplease review @/Users/alex/Downloads/report.pdf`

    expect(
      returnMessageToComposer('agent-session:hand-back-fences', 'msg-1', [{ type: 'text', text }])
    ).toBe(true)

    const draft = readNativeChatComposerDraft('agent-session:hand-back-fences')
    expect(draft.text).toBe(text)
    expect(collectFileChips(draft.document)).toEqual([
      { path: '/Users/alex/Downloads/report.pdf', token: '@/Users/alex/Downloads/report.pdf' }
    ])
  })

  it('skips chip restoration when returned text contains no @ token', () => {
    const text = '```\nconst plain = 1\n```\nno attachments here'
    expect(
      returnMessageToComposer('agent-session:hand-back-plain', 'msg-2', [{ type: 'text', text }])
    ).toBe(true)

    const draft = readNativeChatComposerDraft('agent-session:hand-back-plain')
    expect(draft.text).toBe(text)
    expect(collectFileChips(draft.document)).toEqual([])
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

it('returns a conversation reference without exposing its agent reading instructions in the draft', () => {
  const prompt = conversationReferenceToken({
    uri: conversationReferenceUri('12345678-1234-4234-8234-123456789abc'),
    title: 'Earlier work',
    agent: 'codex'
  })
  expect(
    returnMessageToComposer('agent-session:reference', 'msg-reference', [
      { type: 'text', text: withConversationReferenceInstructions(prompt) }
    ])
  ).toBe(true)
  expect(readNativeChatComposerDraft('agent-session:reference').text).toBe(prompt)
})

it('preserves user-authored <orca-conversation-references> blocks on hand-back', () => {
  const userText =
    'Please explain:\n\n<orca-conversation-references>\nmy custom example\n</orca-conversation-references>'
  expect(
    returnMessageToComposer('agent-session:user-tag', 'msg-user-tag', [
      { type: 'text', text: userText }
    ])
  ).toBe(true)
  expect(readNativeChatComposerDraft('agent-session:user-tag').text).toBe(userText)
})
