// @vitest-environment happy-dom
// A queued reply over the size limit only because of its quote, edited in the mounted queued-message
// editor: removing the quote from its strip must let Save and the Enter shortcut through, each on its
// own, while words still over the limit stay blocked.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useReducer, useRef } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { MAX_PROMPT_BYTES } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import { dispatchStructuredAgentSessionComposerCommand } from '../../../../../../shared/agent-session/view/structured-agent-session-composer'
import { withNativeChatReplyContext } from '../../composer/reply/native-chat-reply-quote'
import { resetNativeChatReplyTargetsForTests } from '../../composer/reply/native-chat-reply-target'
import type { NativeChatStructuredComposerTransport } from '../../composer/submit/native-chat-structured-composer-transport'
import { clearNativeChatComposerDraftsForTests } from '../../drafts/native-chat-draft-reset'
import { createNativeChatQueuedEditDraft } from './native-chat-queued-edit-draft'
import {
  nativeChatQueuedEditEditor,
  useNativeChatQueuedEditLifetime,
  type NativeChatQueuedEditSession
} from './native-chat-queued-edit-session'
import { NativeChatQueuedMessageComposer } from './NativeChatQueuedMessageComposer'

beforeEach(() => {
  localStorage.clear()
  resetNativeChatReplyTargetsForTests()
  clearNativeChatComposerDraftsForTests()
})
afterEach(() => cleanup())

const transport: NativeChatStructuredComposerTransport = {
  capturePresentation: () => () => true,
  send: vi.fn(() => true),
  dispatchCommand: (text) =>
    dispatchStructuredAgentSessionComposerCommand(text, {
      agent: 'claude',
      snapshot: [],
      invokeAction: async () => true,
      setOption: async () => true
    }),
  optionsSurface: {
    getSnapshot: () => [],
    setOption: vi.fn(),
    invokeAction: vi.fn(),
    subscribe: () => () => {}
  },
  optionSnapshot: [],
  onError: vi.fn(),
  runtime: 'local',
  sessionId: 'chat',
  runtimeEnvironmentId: null
}

function EditedCard({ edit, save }: { edit: NativeChatQueuedEditSession; save: () => void }) {
  const [, rerender] = useReducer((count: number) => count + 1, 0)
  const active = useRef<NativeChatQueuedEditSession | null>(edit)
  const reopen = useRef<{ scope: string; messageId: string; stale: string } | null>(null)
  useNativeChatQueuedEditLifetime({
    scope: 'scope',
    shownScope: edit.scopeKey,
    active,
    reopen,
    close: () => {},
    render: () => rerender()
  })
  const editor = nativeChatQueuedEditEditor(edit, 'scope', false, false, save, () => {})!
  return (
    <div data-native-chat-root="true">
      <ul>
        <li>
          <NativeChatQueuedMessageComposer
            editor={editor}
            attachTo={{ terminalTabId: 'tab-1', agent: 'claude', transport }}
          />
        </li>
      </ul>
    </div>
  )
}

function openEdit(words: string) {
  const text = withNativeChatReplyContext(
    words,
    { author: 'agent', excerpt: 'Updated the cards. '.repeat(20).trim() },
    'Claude'
  )
  const body = {
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text }]
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the editor reads the draft fields, body, scope and save state only.
  const edit = {
    ...createNativeChatQueuedEditDraft(body, 'agent-session:chat'),
    scope: 'scope',
    messageId: 'card',
    body,
    acquiring: false,
    uncertain: false,
    closed: false,
    pendingClose: false,
    lease: { end: () => {} }
  } as unknown as NativeChatQueuedEditSession
  const save = vi.fn()
  render(<EditedCard edit={edit} save={save} />, { wrapper: TooltipProvider })
  return { save }
}

const saveButton = () => screen.getByRole('button', { name: 'Save' })
const pressEnter = () =>
  fireEvent.keyDown(screen.getByRole('textbox', { name: 'Edit message' }), { key: 'Enter' })
const removeQuote = () =>
  act(() => {
    fireEvent.click(screen.getByRole('button', { name: 'Cancel reply' }))
  })

it('removing the quote that put a queued reply over the limit re-enables Save', () => {
  // The words fit; the quote in front of them does not.
  const { save } = openEdit('a'.repeat(MAX_PROMPT_BYTES - 64))
  expect(saveButton()).toHaveProperty('disabled', true)
  removeQuote()
  expect(saveButton()).toHaveProperty('disabled', false)
  fireEvent.click(saveButton())
  expect(save).toHaveBeenCalledTimes(1)
})

it('removing the quote that put a queued reply over the limit re-enables the Enter shortcut', () => {
  const { save } = openEdit('a'.repeat(MAX_PROMPT_BYTES - 64))
  pressEnter()
  expect(save).not.toHaveBeenCalled()
  removeQuote()
  pressEnter()
  expect(save).toHaveBeenCalledTimes(1)
})

it('words still over the limit after removing the quote stay blocked for Save and Enter', () => {
  const { save } = openEdit('a'.repeat(MAX_PROMPT_BYTES + 64))
  removeQuote()
  expect(saveButton()).toHaveProperty('disabled', true)
  fireEvent.click(saveButton())
  pressEnter()
  expect(save).not.toHaveBeenCalled()
})
