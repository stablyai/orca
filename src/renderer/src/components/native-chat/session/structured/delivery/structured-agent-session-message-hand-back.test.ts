// @vitest-environment happy-dom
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
})
