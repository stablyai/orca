// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionQueuedMessage } from '../../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import {
  projectStructuredAgentSessionMessages,
  type StructuredAgentSessionOptimisticMessage
} from '../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import type { StructuredAgentSessionSendOutcome } from '../session/structured/delivery/structured-agent-session-send-runtime'
import type { NativeChatStructuredComposerTransport } from '../composer/submit/native-chat-structured-composer-transport'
import type { QueuedMessageCard } from '../../../../../shared/agent-session/view/structured-agent-session-queued-cards'
import type { StructuredAgentSessionAsyncQuestionSkip } from './use-structured-agent-session-async-question-skip'
import { steeringQueuedMessageEchoes } from '../queue/structured-agent-session-sending-queued-cards'
import {
  NativeChatViewTabContext,
  releaseNativeChatViewTabs
} from '../pane/ownership/native-chat-view-memory'
import { NativeChatStructuredAsyncQuestion } from './NativeChatStructuredAsyncQuestion'

// From the agent's question row to the card through the chat's real projection, so each answer
// path is read the way the chat reads it: sent, steered into a running turn, delivered or refused.

const TAB = { tabId: 'tab-1', worktreeId: 'wt-1' }
const PAUSE = 'Another process is editing these files. Pause it?'
const SCOPE = 'Which files should I leave alone?'

beforeEach(() => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these checks read only a tab's id.
  useAppStore.setState({ unifiedTabsByWorktree: { [TAB.worktreeId]: [{ id: TAB.tabId } as Tab] } })
})
afterEach(() => {
  cleanup()
  releaseNativeChatViewTabs([TAB.tabId])
})

let nextSequence = 1
function askRow(questions: { title: string; options?: string[] }[]): AgentJournalRenderItem {
  const sequence = nextSequence++
  return {
    itemId: `ask-${sequence}`,
    revision: 1,
    sequence,
    observedAt: sequence,
    body: {
      kind: 'message',
      role: 'assistant',
      blocks: [
        {
          type: 'tool-call',
          name: 'request_user_input_async',
          callId: `call-${sequence}`,
          input: { questions }
        }
      ]
    }
  }
}

function deliveredRow(id: string, text: string): AgentJournalRenderItem {
  const sequence = nextSequence++
  return {
    itemId: `orca:${id}`,
    revision: 0,
    sequence,
    observedAt: sequence,
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
  }
}

const body = (text: string): AgentSessionQueuedMessage['body'] => ({
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text }]
})

/** A steer the host holds while the agent's turn runs, drawn in the transcript as the chat draws it. */
function steering(id: string, text: string): StructuredAgentSessionOptimisticMessage[] {
  return steeringQueuedMessageEchoes(
    [{ messageId: id, position: 0, body: body(text), state: 'waiting', steers: true }],
    [],
    [],
    { agentWorking: true, queuePaused: false }
  )
}

/** A send to an idle agent the host has recorded but not yet delivered. */
const recorded = (id: string, text: string): StructuredAgentSessionOptimisticMessage[] => [
  { clientMessageId: id, body: body(text), queuedAt: 1, phase: 'recorded' }
]

function transcript(
  items: AgentJournalRenderItem[],
  echoes: StructuredAgentSessionOptimisticMessage[] = [],
  submissions: AgentJournalSubmission[] = []
): NativeChatMessage[] {
  return projectStructuredAgentSessionMessages(items, echoes, submissions)
}

function sender() {
  const settles: ((outcome: StructuredAgentSessionSendOutcome) => void)[] = []
  const send = vi.fn<NativeChatStructuredComposerTransport['send']>((_text, _files, options) => {
    options?.onCreated?.(`answer-${settles.length + 1}`)
    settles.push((outcome) => options?.onSettled?.(outcome))
    return true
  })
  const settle = async (outcome: StructuredAgentSessionSendOutcome): Promise<void> => {
    await act(async () => settles.at(-1)?.(outcome))
  }
  return { send, settle, sentText: (): string => String(send.mock.lastCall?.[0]) }
}

type ChatState = {
  working?: boolean
  queuedCards?: Pick<QueuedMessageCard, 'messageId' | 'text' | 'hold'>[]
  submissions?: AgentJournalSubmission[]
  skip?: StructuredAgentSessionAsyncQuestionSkip
}

function chat(
  messages: NativeChatMessage[],
  send: NativeChatStructuredComposerTransport['send'],
  working: boolean | ChatState = false
): React.JSX.Element {
  const state = typeof working === 'boolean' ? { working } : working
  return (
    <TooltipProvider>
      <NativeChatViewTabContext value={TAB}>
        <NativeChatStructuredAsyncQuestion
          paneKey="pane"
          sourceKey="source"
          sourceScope="scope"
          session={{ messages, readPhase: 'ready' }}
          working={state.working ?? false}
          queuedCards={state.queuedCards}
          submissions={state.submissions}
          skip={state.skip}
          send={send}
        />
      </NativeChatViewTabContext>
    </TooltipProvider>
  )
}

const card = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('[data-native-chat-question-card]')
const dockContents = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('[data-native-chat-dock-contents]')
const promptStrip = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('[data-native-chat-prompt-strip="true"]')
const collapseButton = (): HTMLButtonElement | null =>
  card()?.querySelector<HTMLButtonElement>('button[aria-label="Collapse"]') ?? null
const expandButton = (): HTMLButtonElement | null =>
  promptStrip()?.querySelector<HTMLButtonElement>('button[aria-label="Expand"]') ?? null
const confirmButton = (): HTMLButtonElement => {
  const buttons = card()!.querySelectorAll<HTMLButtonElement>(
    '.native-chat-question-card-footer button'
  )
  return [...buttons].at(-1)!
}
const sending = (): boolean => confirmButton().textContent?.startsWith('Sending') === true

function typeAnswer(value: string): void {
  const field = card()!.querySelector<HTMLTextAreaElement | HTMLInputElement>('textarea, input')!
  act(() => {
    const prototype =
      field instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const submit = (): void => act(() => confirmButton().click())

function pickFirstOption(): void {
  act(() => card()!.querySelector<HTMLButtonElement>('button[aria-pressed]')!.click())
  submit()
}

function handedOff(
  queuedId: string,
  dispatchState: AgentJournalSubmission['dispatchState']
): AgentJournalSubmission {
  return {
    clientMessageId: `${queuedId}-sent`,
    queuedMessageId: queuedId,
    fence: 1,
    payloadFingerprint: 'answer',
    dispatchState,
    providerItemId: null,
    reason: null,
    submittedAt: 1,
    resolvedAt: dispatchState === 'pending' ? null : 2
  }
}

it('lets a typed answer steered into a running turn close its card instead of holding it at Sending', async () => {
  const ask = askRow([{ title: PAUSE }])
  const { send, settle, sentText } = sender()
  const view = render(chat(transcript([ask]), send, true))
  typeAnswer('ok to overlap')
  submit()
  expect(sentText()).toBe(`> ${PAUSE}\n\nok to overlap`)
  await settle('recorded')
  // The host holds it as a steer until the turn takes it in, which may be many minutes.
  view.rerender(chat(transcript([ask], steering('answer-1', sentText())), send, true))
  expect(card()).toBeNull()
  view.rerender(chat(transcript([ask, deliveredRow('answer-1', sentText())]), send, true))
  expect(card()).toBeNull()
  expect(send).toHaveBeenCalledTimes(1)
})

it('holds a picked option at Sending only until the idle agent gets it', async () => {
  const ask = askRow([{ title: PAUSE, options: ['Yes', 'No'] }])
  const { send, settle, sentText } = sender()
  const view = render(chat(transcript([ask]), send))
  pickFirstOption()
  expect(sentText()).toBe(`> ${PAUSE}\n\nYes`)
  await settle('recorded')
  view.rerender(chat(transcript([ask], recorded('answer-1', sentText())), send))
  expect(sending()).toBe(true)
  expect(confirmButton().disabled).toBe(true)
  view.rerender(chat(transcript([ask, deliveredRow('answer-1', sentText())]), send))
  expect(card()).toBeNull()
})

it('closes a several-question card on its steered answer', async () => {
  const ask = askRow([{ title: PAUSE }, { title: SCOPE }])
  const { send, settle, sentText } = sender()
  const view = render(chat(transcript([ask]), send, true))
  typeAnswer('yes')
  submit()
  typeAnswer('src/main')
  submit()
  expect(sentText()).toBe(`> ${PAUSE}\n\nyes\n\n> ${SCOPE}\n\nsrc/main`)
  await settle('recorded')
  view.rerender(chat(transcript([ask], steering('answer-1', sentText())), send, true))
  expect(card()).toBeNull()
})

it('leaves questions a held steer does not quote open to answer', () => {
  const first = askRow([{ title: PAUSE }])
  const second = askRow([{ title: SCOPE }])
  const { send } = sender()
  // Typed in the composer: one answers the first question, one answers none.
  render(
    chat(
      transcript(
        [first, second],
        [...steering('steer-1', `> ${PAUSE}\n\nyes`), ...steering('steer-2', 'also run lint')]
      ),
      send,
      true
    )
  )
  expect(card()!.textContent).toContain(SCOPE)
  expect(card()!.textContent).not.toContain(PAUSE)
  expect(sending()).toBe(false)
  typeAnswer('src/main')
  expect(confirmButton().disabled).toBe(false)
})

it('hides a dismissed card without sending anything', () => {
  const { send } = sender()
  render(chat(transcript([askRow([{ title: PAUSE }])]), send))
  act(() => card()!.querySelector<HTMLButtonElement>('button[aria-label="Cancel"]')!.click())
  expect(card()).toBeNull()
  expect(send).not.toHaveBeenCalled()
})

it('gives a refused answer back to its card to send again', async () => {
  const ask = askRow([{ title: PAUSE }])
  const { send, settle } = sender()
  const view = render(chat(transcript([ask]), send, true))
  typeAnswer('ok to overlap')
  submit()
  expect(sending()).toBe(true)
  await settle('returned')
  view.rerender(chat(transcript([ask]), send, true))
  expect(sending()).toBe(false)
  expect(card()!.textContent).toContain(PAUSE)
  submit()
  expect(send).toHaveBeenCalledTimes(2)
})

it('closes a card shown from the host waiting state when a held steer answers it', async () => {
  // The question's row is older than the loaded page, so the card comes from the host's status.
  const skip: StructuredAgentSessionAsyncQuestionSkip = {
    skippedThrough: undefined,
    awaiting: { itemId: 'ask-older', text: PAUSE }
  }
  const page: AgentJournalRenderItem = {
    itemId: 'later-reply',
    revision: 1,
    sequence: nextSequence++,
    observedAt: 1,
    body: {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text: 'Still checking.' }]
    }
  }
  const { send, settle, sentText } = sender()
  const view = render(chat(transcript([page]), send, { working: true, skip }))
  expect(card()!.textContent).toContain(PAUSE)
  typeAnswer('ok to overlap')
  submit()
  await settle('recorded')
  view.rerender(
    chat(transcript([page], steering('answer-1', sentText())), send, { working: true, skip })
  )
  expect(card()).toBeNull()
})

it('keeps a steered answer closed from turn end through its queue card, handoff and delivery', async () => {
  const ask = askRow([{ title: PAUSE }])
  const { send, settle, sentText } = sender()
  const view = render(chat(transcript([ask]), send, true))
  typeAnswer('ok to overlap')
  submit()
  await settle('recorded')
  const text = sentText()
  view.rerender(chat(transcript([ask], steering('answer-1', text)), send, true))
  expect(card()).toBeNull()
  // The turn ended before taking it in: the host shows it as a plain queue card.
  const queued = [{ messageId: 'answer-1', text, hold: 'turn' as const }]
  view.rerender(chat(transcript([ask]), send, { queuedCards: queued }))
  expect(card()).toBeNull()
  const sent = deliveredRow('answer-1-sent', text)
  view.rerender(
    chat(transcript([ask, sent], [], [handedOff('answer-1', 'pending')]), send, {
      submissions: [handedOff('answer-1', 'pending')]
    })
  )
  expect(card()).toBeNull()
  view.rerender(
    chat(transcript([ask, sent], [], [handedOff('answer-1', 'accepted')]), send, {
      submissions: [handedOff('answer-1', 'accepted')]
    })
  )
  expect(card()).toBeNull()
  expect(send).toHaveBeenCalledTimes(1)
})

it('gives an answer back to send again when its held steer is withdrawn', async () => {
  const ask = askRow([{ title: PAUSE }])
  const { send, settle, sentText } = sender()
  const view = render(chat(transcript([ask]), send, true))
  typeAnswer('ok to overlap')
  submit()
  await settle('recorded')
  view.rerender(chat(transcript([ask], steering('answer-1', sentText())), send, true))
  expect(card()).toBeNull()
  // Deleted from another device before the turn took it in: no submission ever follows.
  view.rerender(chat(transcript([ask]), send, true))
  expect(card()!.textContent).toContain(PAUSE)
  expect(sending()).toBe(false)
  typeAnswer('ok to overlap')
  submit()
  expect(send).toHaveBeenCalledTimes(2)
})

it('keeps a steer refused at handoff closed while its returned card holds it, then gives it back', async () => {
  const ask = askRow([{ title: PAUSE }])
  const { send, settle, sentText } = sender()
  const view = render(chat(transcript([ask]), send, true))
  typeAnswer('ok to overlap')
  submit()
  await settle('recorded')
  const text = sentText()
  view.rerender(chat(transcript([ask], steering('answer-1', text)), send, true))
  const refused = [handedOff('answer-1', 'rejected')]
  const returned = [{ messageId: 'answer-1', text, hold: 'returned' as const }]
  view.rerender(
    chat(transcript([ask], [], refused), send, { submissions: refused, queuedCards: returned })
  )
  expect(card()).toBeNull()
  // The person deletes the returned card: the question is theirs to answer again.
  view.rerender(chat(transcript([ask], [], refused), send, { submissions: refused }))
  expect(card()!.textContent).toContain(PAUSE)
  expect(sending()).toBe(false)
})

it('folds a multi-question async card into a prompt strip without sending or dismissing', () => {
  const ask = askRow([
    { title: PAUSE, options: ['Yes', 'No'] },
    { title: SCOPE, options: ['src/main', 'src/renderer'] }
  ])
  const { send } = sender()
  render(chat(transcript([ask]), send))

  const collapse = collapseButton()
  expect(collapse).not.toBeNull()
  expect(collapse!.getAttribute('aria-expanded')).toBe('true')
  expect(promptStrip()).toBeNull()
  expect(dockContents()!.hidden).toBe(false)
  expect(dockContents()!.hasAttribute('inert')).toBe(false)

  act(() => collapse!.click())

  expect(dockContents()!.hidden).toBe(true)
  expect(dockContents()!.hasAttribute('inert')).toBe(true)
  expect(promptStrip()).not.toBeNull()
  expect(promptStrip()!.textContent).toContain(PAUSE)
  expect(expandButton()).not.toBeNull()
  expect(expandButton()!.getAttribute('aria-expanded')).toBe('false')
  expect(card()).not.toBeNull()
  expect(send).not.toHaveBeenCalled()
})

it('preserves step, selections, and draft across collapse, unmount/remount, and expand', () => {
  const ask = askRow([{ title: PAUSE, options: ['Yes', 'No'] }, { title: SCOPE }])
  const messages = transcript([ask])
  const { send, sentText } = sender()
  const view = render(chat(messages, send))

  pickFirstOption()
  expect(card()!.textContent).toContain(SCOPE)
  typeAnswer('src/main')

  act(() => collapseButton()!.click())
  expect(dockContents()!.hidden).toBe(true)
  expect(promptStrip()).not.toBeNull()

  view.unmount()
  render(chat(messages, send))

  expect(dockContents()!.hidden).toBe(true)
  expect(dockContents()!.hasAttribute('inert')).toBe(true)
  expect(promptStrip()).not.toBeNull()

  act(() => expandButton()!.click())

  expect(dockContents()!.hidden).toBe(false)
  expect(dockContents()!.hasAttribute('inert')).toBe(false)
  expect(promptStrip()).toBeNull()
  expect(card()!.textContent).toContain(SCOPE)
  const field = card()!.querySelector<HTMLTextAreaElement | HTMLInputElement>('textarea, input')!
  expect(field.value).toBe('src/main')

  submit()
  expect(send).toHaveBeenCalledTimes(1)
  expect(sentText()).toBe(`> ${PAUSE}\n\nYes\n\n> ${SCOPE}\n\nsrc/main`)
})

it('folds on Escape when idle, and blocks collapse and Escape while submitting', () => {
  const ask = askRow([{ title: PAUSE, options: ['Yes', 'No'] }, { title: SCOPE }])
  const { send } = sender()
  render(chat(transcript([ask]), send))

  act(() => {
    card()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  expect(dockContents()!.hidden).toBe(true)
  expect(promptStrip()).not.toBeNull()
  expect(send).not.toHaveBeenCalled()

  act(() => expandButton()!.click())
  expect(promptStrip()).toBeNull()

  pickFirstOption()
  typeAnswer('src/main')
  submit()
  expect(sending()).toBe(true)
  expect(collapseButton()!.disabled).toBe(true)

  act(() => {
    collapseButton()!.click()
    card()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  expect(dockContents()!.hidden).toBe(false)
  expect(promptStrip()).toBeNull()
})

it('clears the collapsed strip when answered via composer and expands a newer question', () => {
  const first = askRow([{ title: PAUSE }, { title: SCOPE }])
  const { send } = sender()
  const view = render(chat(transcript([first]), send, true))

  act(() => collapseButton()!.click())
  expect(promptStrip()).not.toBeNull()

  const answerText = `> ${PAUSE}\n\nyes\n\n> ${SCOPE}\n\nsrc/main`
  view.rerender(chat(transcript([first], steering('composer-1', answerText)), send, true))
  expect(card()).toBeNull()
  expect(promptStrip()).toBeNull()
  expect(dockContents()).toBeNull()

  const delivered = deliveredRow('composer-1', answerText)
  view.rerender(chat(transcript([first, delivered]), send))
  expect(card()).toBeNull()
  expect(promptStrip()).toBeNull()

  const second = askRow([{ title: 'Run tests after applying?' }])
  view.rerender(chat(transcript([first, delivered, second]), send))
  expect(card()).not.toBeNull()
  expect(card()!.textContent).toContain('Run tests after applying?')
  expect(dockContents()!.hidden).toBe(false)
  expect(dockContents()!.hasAttribute('inert')).toBe(false)
  expect(promptStrip()).toBeNull()
})

it('does not steal focus from the composer when an async question arrives', () => {
  const external = document.createElement('input')
  document.body.append(external)
  try {
    external.focus()
    expect(document.activeElement).toBe(external)

    const ask = askRow([{ title: PAUSE, options: ['Yes', 'No'] }])
    const { send } = sender()
    render(chat(transcript([ask]), send))

    expect(card()).not.toBeNull()
    expect(document.activeElement).toBe(external)
  } finally {
    external.remove()
  }
})

it('focuses an option-based async question card on expand so Escape folds it again', () => {
  const ask = askRow([{ title: PAUSE, options: ['Yes', 'No'] }])
  const { send } = sender()
  render(chat(transcript([ask]), send))

  act(() => collapseButton()!.click())
  expect(promptStrip()).not.toBeNull()

  const expand = expandButton()!
  act(() => {
    expand.focus()
    expand.click()
  })

  expect(promptStrip()).toBeNull()
  expect(document.activeElement).toBe(card())

  act(() => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    )
  })
  expect(dockContents()!.hidden).toBe(true)
  expect(promptStrip()).not.toBeNull()
})

it('focuses the free-text answer field with caret at the end when expanding a no-options card', () => {
  const ask = askRow([{ title: SCOPE }])
  const { send } = sender()
  render(chat(transcript([ask]), send))

  typeAnswer('src/main')
  act(() => collapseButton()!.click())
  expect(promptStrip()).not.toBeNull()

  const expand = expandButton()!
  act(() => {
    expand.focus()
    expand.click()
  })

  expect(promptStrip()).toBeNull()
  const field = card()!.querySelector<HTMLTextAreaElement>('textarea')!
  expect(document.activeElement).toBe(field)
  expect(field.selectionStart).toBe('src/main'.length)
  expect(field.selectionEnd).toBe('src/main'.length)
})
