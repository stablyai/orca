// @vitest-environment happy-dom
import { beforeEach, expect, it } from 'vitest'
import {
  createNativeChatQueuedEditDraft,
  handBackNativeChatQueuedEdit,
  nativeChatQueuedEditDirty,
  nativeChatQueuedEditInput
} from './native-chat-queued-edit-draft'
import { withNativeChatReplyContext } from '../../composer/reply/native-chat-reply-quote'
import {
  readNativeChatReplyTarget,
  resetNativeChatReplyTargetsForTests,
  setNativeChatReplyTarget
} from '../../composer/reply/native-chat-reply-target'
import { promptTextContent } from '../../composer/editor/native-chat-prompt-document-text'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '../../drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from '../../drafts/native-chat-draft-reset'
import { returnMessageToComposer } from '../../session/structured/delivery/structured-agent-session-message-hand-back'

const SENT = withNativeChatReplyContext(
  'Why blue?',
  { author: 'agent', excerpt: 'Updated the cards.' },
  'Claude'
)
const queued = () => ({
  kind: 'message' as const,
  role: 'user' as const,
  blocks: [{ type: 'text' as const, text: SENT }]
})

beforeEach(() => {
  localStorage.clear()
  resetNativeChatReplyTargetsForTests()
  clearNativeChatComposerDraftsForTests()
})

it('edits a queued reply as words plus a strip and saves it unchanged as the same text', () => {
  const edit = createNativeChatQueuedEditDraft(queued(), 'agent-session:main')
  expect(readNativeChatComposerDraft(edit.scopeKey).text).toBe('Why blue?')
  expect(readNativeChatReplyTarget(edit.scopeKey)?.excerpt).toBe('Updated the cards.')
  expect(nativeChatQueuedEditDirty(edit)).toBe(false)
  expect(nativeChatQueuedEditInput(edit, true, false).text).toBe(SENT)
})

it('an edit handed back to a box already answering another message keeps its quote in what the editor shows', () => {
  setNativeChatReplyTarget('agent-session:busy', {
    id: 'b',
    messageId: 'm-b',
    author: 'agent',
    excerpt: 'Another answer.'
  })
  const edit = createNativeChatQueuedEditDraft(queued(), 'agent-session:busy')
  const edited = 'Why blue, really?'
  updateNativeChatComposerDraft(
    edit.scopeKey,
    { text: edited, document: promptTextContent(edited) },
    'immediate'
  )
  handBackNativeChatQueuedEdit(edit)
  const returned = readNativeChatComposerDraft('agent-session:busy')
  const quoted = SENT.replace('Why blue?', edited)
  expect(returned.text).toBe(quoted)
  // The editor rebuilds its text from the document, so typing there must not drop the quote.
  const lines = (returned.document?.content ?? []).map((paragraph) =>
    (paragraph.content ?? []).map((node) => node.text ?? '').join('')
  )
  expect(lines.join('\n')).toBe(quoted)
  expect(readNativeChatReplyTarget('agent-session:busy')?.id).toBe('b')
})

it('the same rebuilt quote handed back again is already there: the words come back once, with no second quote', () => {
  // Rewind puts the words back with their reply strip, which names no message.
  returnMessageToComposer('agent-session:again', 'first', [{ type: 'text', text: SENT }])
  const strip = readNativeChatReplyTarget('agent-session:again')
  expect(strip?.messageId).toBe('')
  // A queued edit of the same reply, handed back into that box.
  const edit = createNativeChatQueuedEditDraft(queued(), 'agent-session:again')
  updateNativeChatComposerDraft(
    edit.scopeKey,
    {
      text: 'Why blue, really?',
      document: promptTextContent('Why blue, really?')
    },
    'immediate'
  )
  handBackNativeChatQueuedEdit(edit)
  // Rewind of the same reply again.
  returnMessageToComposer('agent-session:again', 'second', [{ type: 'text', text: SENT }])
  const words = readNativeChatComposerDraft('agent-session:again').text
  expect(words.startsWith('Why blue?')).toBe(true)
  expect(words).toContain('Why blue, really?')
  expect(words.endsWith('Why blue?')).toBe(true)
  expect(words).not.toContain('Replying to')
  expect(readNativeChatReplyTarget('agent-session:again')?.id).toBe(strip?.id)
})
