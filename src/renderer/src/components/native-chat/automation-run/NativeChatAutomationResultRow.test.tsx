// @vitest-environment happy-dom
// A scheduled run's result card in Bot Home Chat replies like a regular assistant message:
// its header Reply (and right-click Reply) quote the run result into the Home composer.
import { cleanup, fireEvent, render } from '@testing-library/react'
import { useEffect, useRef } from 'react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import {
  AUTOMATION_RESULT_NOTE_PRESENTATION,
  automationResultNoteText,
  makeAutomationResultNote,
  type AutomationResultNote
} from '../../../../../shared/bots/bot-automation-result-note'
import { setNativeChatComposerDraftOwnerResolver } from '../drafts/native-chat-composer-draft-memory'
import { registerNativeChatComposerDestination } from '../composer/focus/native-chat-composer-destination'
import type { NativeChatComposerHandle } from '../composer/native-chat-composer-types'
import {
  readNativeChatReplyTarget,
  resetNativeChatReplyTargetsForTests
} from '../composer/reply/native-chat-reply-target'
import { withNativeChatReplyContext } from '../composer/reply/native-chat-reply-quote'
import { readNativeChatContextMenuTarget } from '../pane/actions/native-chat-context-menu-target'
import { nativeChatRowCopyText } from '../messages/actions/native-chat-message-copy-text'
import { NativeChatAutomationResultRow } from './NativeChatAutomationResultRow'

const MESSAGE_ID = 'automation-result:run-1'
const SCOPE = 'agent-session:home'
const RESULT = 'Three advisories and two stale branches.\nSecond line: act on the first.'

function note(overrides: Partial<AutomationResultNote> = {}): AutomationResultNote {
  return {
    ...makeAutomationResultNote({
      automationId: 'auto-1',
      automationName: 'Weekly digest',
      botName: 'Atlas',
      runId: 'run-1',
      trigger: 'schedule',
      outcome: 'finished',
      result: RESULT,
      at: new Date(2026, 10, 9, 6, 19).getTime()
    }),
    ...overrides
  }
}

/** The transcript message drawing the note, as the journal item's block carries it. */
function messageFor(given: AutomationResultNote): NativeChatMessage {
  return {
    id: MESSAGE_ID,
    role: 'system',
    blocks: [
      {
        type: 'text',
        text: automationResultNoteText(given),
        presentation: AUTOMATION_RESULT_NOTE_PRESENTATION,
        automationResult: given
      }
    ],
    timestamp: given.at,
    source: 'transcript'
  }
}

const composerHandle: NativeChatComposerHandle = {
  insertAgentReferences: () => false,
  focus: () => true,
  insertTypedText: () => false,
  acceptsText: () => true,
  appendText: () => {},
  handlePasteEvent: () => {},
  pasteFromClipboard: () => {},
  contains: () => false
}

/** The result row over the Home chat's root, with its message box registered as the primary composer. */
function HomeChat({ given }: { given: AutomationResultNote }): React.JSX.Element {
  const boxRef = useRef<HTMLDivElement | null>(null)
  const handleRef = useRef({ current: composerHandle })
  useEffect(
    () =>
      boxRef.current
        ? registerNativeChatComposerDestination(boxRef.current, handleRef.current, true, SCOPE)
        : undefined,
    []
  )
  return (
    <div data-native-chat-root="true">
      <NativeChatAutomationResultRow note={given} messageId={MESSAGE_ID} />
      <div ref={boxRef} />
    </div>
  )
}

beforeEach(() => {
  localStorage.clear()
  resetNativeChatReplyTargetsForTests()
  setNativeChatComposerDraftOwnerResolver(() => undefined)
})
afterEach(() => cleanup())

it('hover Reply puts a reply-quote of the run result into the Home composer', () => {
  const view = render(<HomeChat given={note()} />, { wrapper: TooltipProvider })
  const reply = view.container.querySelector('[data-native-chat-reply-action]')
  expect(reply).not.toBeNull()
  fireEvent.click(reply!)
  const target = readNativeChatReplyTarget(SCOPE)
  expect(target).toMatchObject({
    messageId: MESSAGE_ID,
    author: 'agent',
    agentLabel: 'Atlas',
    excerpt: RESULT
  })
  expect(withNativeChatReplyContext('Confirm the first advisory', target, 'Atlas')).toBe(
    '> Replying to the earlier message from Atlas:\n' +
      '> Three advisories and two stale branches.\n' +
      '> Second line: act on the first.\n\n' +
      'Confirm the first advisory'
  )
})

it('right-click Reply quotes the full run result, not only its first line', () => {
  const given = note()
  const message = messageFor(given)
  const view = render(<HomeChat given={given} />, { wrapper: TooltipProvider })
  const row = view.container.querySelector('[data-native-chat-message-id]')
  expect(row).not.toBeNull()
  const menu = readNativeChatContextMenuTarget(row, {
    root: view.container.querySelector('[data-native-chat-root]'),
    composer: null,
    messageList: {
      messageCopyText: (id) => (id === MESSAGE_ID ? nativeChatRowCopyText(message) : null)
    },
    linkContext: null
  })
  expect(menu.messageText).toBe(RESULT)
  expect(menu.replyTo?.source).toEqual({
    messageId: MESSAGE_ID,
    author: 'agent',
    text: RESULT
  })
})

it('an empty result offers no Reply anywhere', () => {
  const given = note({ result: '' })
  const message = messageFor(given)
  const view = render(<HomeChat given={given} />, { wrapper: TooltipProvider })
  expect(view.container.querySelector('[data-native-chat-reply-action]')).toBeNull()
  const row = view.container.querySelector('[data-native-chat-message-id]')
  const menu = readNativeChatContextMenuTarget(row, {
    root: view.container.querySelector('[data-native-chat-root]'),
    composer: null,
    messageList: {
      messageCopyText: (id) => (id === MESSAGE_ID ? nativeChatRowCopyText(message) : null)
    },
    linkContext: null
  })
  expect(menu.replyTo).toBeNull()
})
