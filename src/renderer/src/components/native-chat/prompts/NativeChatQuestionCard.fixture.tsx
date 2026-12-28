import { defineFixture } from '../../../component-fixtures/component-fixture'
import { NativeChatAwaitingInputRow } from './NativeChatAwaitingInputRow'
import { NativeChatContextUsageRing } from '../usage/NativeChatContextUsageRing'
import { NativeChatQuestionCard } from './NativeChatQuestionCard'
import { nativeChatAppearanceStyle } from '../appearance/native-chat-appearance-style'
import { useState } from 'react'
import { NativeChatFileLinkExistenceContext } from '../links/actions/native-chat-file-link-existence'
import { NativeChatStructuredAsyncQuestion } from './NativeChatStructuredAsyncQuestion'
import { projectStructuredAgentSessionMessages } from '@/runtime/native-chat/session-read/structured-agent-session-message-projection'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { NativeChatLinkClickContext } from '../links/actions/native-chat-link-click-context'

function QuestionControls({
  invertedAccent = false,
  question = 'Where should this run?',
  description = 'Use this computer.'
}: {
  invertedAccent?: boolean
  question?: string
  description?: string
}) {
  return (
    <div
      className="native-chat-appearance bg-chat-canvas p-4"
      style={{
        ...nativeChatAppearanceStyle({}),
        ...(invertedAccent
          ? { '--accent': 'var(--foreground)', '--accent-foreground': 'var(--background)' }
          : {})
      }}
    >
      <NativeChatContextUsageRing
        usage={{
          usedTokens: 42_000,
          windowTokens: 200_000,
          percentage: 21,
          estimated: false,
          rows: []
        }}
      />
      <NativeChatQuestionCard
        prompt={{
          questions: [
            {
              question,
              multiSelect: true,
              options: [
                { label: 'Local', description },
                { label: 'Remote', description: 'Use the connected host.' }
              ]
            }
          ]
        }}
        onAnswer={() => {}}
        onCancel={() => {}}
      />
    </div>
  )
}

export const standard = defineFixture({ width: 560, render: () => <QuestionControls /> })

export const invertedAccent = defineFixture({
  width: 560,
  render: () => <QuestionControls invertedAccent />,
  interact: (frame) => frame.querySelector<HTMLButtonElement>('button[aria-pressed]')?.click()
})

export const multiline = defineFixture({
  width: 560,
  render: () => (
    <QuestionControls
      question={
        'Where should this run?\n\n- Local keeps changes on this computer\n- Remote uses the host'
      }
      description={'Use this computer.\nKeeps the current workspace.'}
    />
  )
})

const longDecision = (
  <div className="native-chat-appearance bg-chat-canvas p-4" style={nativeChatAppearanceStyle({})}>
    <NativeChatQuestionCard
      prompt={{
        questions: [
          {
            question:
              'Accept this consequence of the narrower coverage? If you clear a card and its reminder is missed after a restart, it can stay absent from Activity until the bot posts again. It remains available in Items, and the other review and merge gates are unchanged.',
            multiSelect: false,
            options: [
              {
                label:
                  'Accept this consequence within the approved coverage; continue through the existing gates.'
              },
              {
                label:
                  'Require cleared cards to reappear in Activity too; assess the smallest correction first.'
              }
            ]
          }
        ]
      }}
      onAnswer={() => {}}
      onCancel={() => {}}
      onCollapse={() => {}}
    />
  </div>
)

export const longQuestion = defineFixture({ width: 620, render: () => longDecision })

export const longQuestionTyped = defineFixture({
  width: 620,
  render: () => longDecision,
  interact: async (frame) => {
    const field = frame.querySelector<HTMLTextAreaElement>('[data-native-chat-answer-field]')!
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      field,
      'Accept it, but log every missed reminder.'
    )
    field.dispatchEvent(new Event('input', { bubbles: true }))
    field.focus()
    await new Promise(requestAnimationFrame)
  }
})

export const multiStep = defineFixture({
  width: 560,
  render: () => (
    <div
      className="native-chat-appearance bg-chat-canvas p-4"
      style={nativeChatAppearanceStyle({})}
    >
      <NativeChatQuestionCard
        prompt={{
          questions: [
            {
              question: 'Where should this run?',
              header: 'Location',
              multiSelect: false,
              options: [{ label: 'Local' }, { label: 'Remote' }]
            },
            {
              question: 'Which connection should it use?',
              header: 'Connection',
              multiSelect: false,
              options: [{ label: 'Current host' }, { label: 'Another host' }]
            }
          ]
        }}
        onAnswer={() => {}}
        onCancel={() => {}}
      />
    </div>
  )
})

export const narrowMultiStep = defineFixture({
  width: 360,
  render: () => (
    <div
      className="native-chat-appearance bg-chat-canvas p-4"
      style={nativeChatAppearanceStyle({})}
    >
      <NativeChatQuestionCard
        prompt={{
          questions: [
            {
              question: 'Which connection should the new workspace use before it starts?',
              multiSelect: false,
              options: [{ label: 'Current host' }, { label: 'Another host' }]
            },
            {
              question: 'Which connection should it use next?',
              multiSelect: false,
              options: [{ label: 'Current host' }, { label: 'Another host' }]
            }
          ]
        }}
        onAnswer={() => {}}
        onCancel={() => {}}
      />
    </div>
  )
})

export const veryNarrowMultiStep = defineFixture({
  width: 220,
  render: () => (
    <div
      className="native-chat-appearance bg-chat-canvas p-2"
      style={nativeChatAppearanceStyle({})}
    >
      <NativeChatQuestionCard
        prompt={{
          questions: [
            {
              question: 'Which connection should the new workspace use before it starts?',
              multiSelect: false,
              options: [{ label: 'Current host' }, { label: 'Another host' }]
            },
            {
              question: 'Which connection should it use next?',
              multiSelect: false,
              options: [{ label: 'Current host' }, { label: 'Another host' }]
            }
          ]
        }}
        onAnswer={() => {}}
        onCancel={() => {}}
      />
    </div>
  )
})

function PendingAsyncQuestion() {
  const [pending, setPending] = useState(false)
  const title = 'What would you most like to do this weekend?'
  const ask: AgentJournalRenderItem = {
    itemId: 'weekend-question',
    sequence: 1,
    revision: 0,
    observedAt: 1,
    body: {
      kind: 'message',
      role: 'assistant',
      blocks: [
        {
          type: 'tool-call',
          name: 'request_user_input_async',
          input: {
            questions: [
              {
                title,
                options: [
                  'Relax at home',
                  'Get outside',
                  'See friends or family',
                  'Work on a project'
                ]
              }
            ]
          }
        }
      ]
    }
  }
  const answer: AgentJournalRenderItem = {
    itemId: agentJournalSubmissionKey('weekend-answer'),
    sequence: 2,
    revision: 0,
    observedAt: 2,
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: `> ${title}\n\nGet outside` }]
    }
  }
  const submission: AgentJournalSubmission = {
    clientMessageId: 'weekend-answer',
    fence: 1,
    payloadFingerprint: 'weekend-answer',
    dispatchState: 'pending',
    providerItemId: null,
    reason: null,
    submittedAt: 2,
    resolvedAt: null,
    handoverRecorded: true
  }
  return (
    <div
      className="native-chat-appearance bg-chat-canvas p-4"
      style={nativeChatAppearanceStyle({})}
    >
      <NativeChatStructuredAsyncQuestion
        paneKey="weekend-question"
        sourceKey="fixture/session/epoch"
        sourceScope="journal/session/epoch"
        session={{
          readPhase: 'ready',
          messages: projectStructuredAgentSessionMessages(
            pending ? [ask, answer] : [ask],
            [],
            pending ? [submission] : []
          )
        }}
        send={(_text, _images, request) => {
          setPending(true)
          queueMicrotask(() => request?.onSettled?.('recorded'))
          return true
        }}
      />
    </div>
  )
}

export const pendingAnswer = defineFixture({
  width: 560,
  render: () => <PendingAsyncQuestion />,
  interact: async (frame) => {
    const option = [...frame.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].find(
      (button) => button.textContent?.includes('Get outside')
    )!
    option.click()
    await new Promise(requestAnimationFrame)
    ;[...frame.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.startsWith('Submit'))
      ?.click()
    await new Promise(requestAnimationFrame)
  }
})

const linkSnapshot = {
  check: (link: { pathText: string }) => link.pathText === '/tmp/question-mock.html',
  peek: () => false
}

const preventLinkDefault = (event: { preventDefault: () => void }): void => event.preventDefault()

const linkExistence = {
  watch: () => ({ subscribe: () => () => {}, getSnapshot: () => linkSnapshot }),
  recheck: () => {}
}

export const links = defineFixture({
  width: 720,
  render: () => (
    <NativeChatFileLinkExistenceContext.Provider value={linkExistence}>
      <NativeChatLinkClickContext value={preventLinkDefault}>
        <QuestionControls
          question={
            'For the reset time and Continue now action, the proposed surfaces are shown in /tmp/question-mock.html. See [the proposal](https://example.com/proposal).\nWhich surface should carry it?'
          }
        />
      </NativeChatLinkClickContext>
    </NativeChatFileLinkExistenceContext.Provider>
  )
})

export const historyLinks = defineFixture({
  width: 720,
  render: () => (
    <NativeChatFileLinkExistenceContext.Provider value={linkExistence}>
      <NativeChatLinkClickContext value={preventLinkDefault}>
        <div
          className="native-chat-appearance bg-chat-canvas p-4"
          style={nativeChatAppearanceStyle({})}
        >
          <NativeChatAwaitingInputRow
            subject={{
              kind: 'questions',
              questions: [
                'Review /tmp/question-mock.html. Which surface should carry it?',
                'See [the proposal](https://example.com/proposal). Continue?'
              ]
            }}
            pending={false}
          />
        </div>
      </NativeChatLinkClickContext>
    </NativeChatFileLinkExistenceContext.Provider>
  ),
  interact: (frame) => frame.querySelector<HTMLButtonElement>('button[aria-expanded]')?.click()
})

export const previews = defineFixture({
  width: 560,
  render: () => (
    <div
      className="native-chat-appearance bg-chat-canvas p-4"
      style={nativeChatAppearanceStyle({})}
    >
      <NativeChatQuestionCard
        prompt={{
          questions: [
            {
              question: 'Which layout should the settings page use?',
              multiSelect: false,
              options: [
                {
                  label: 'Sidebar',
                  description: 'Sections listed on the left.',
                  preview:
                    '┌──────────┬───────────────────────────┐\n│ General  │ Theme      [ Dark     ▾ ] │\n│ Editor   │ Font size  [ 13         ] │\n│ Terminal │                           │\n└──────────┴───────────────────────────┘'
                },
                {
                  label: 'Tabs',
                  description: 'Sections as tabs across the top.',
                  preview:
                    '┌─────────┬────────┬──────────┐\n│ General │ Editor │ Terminal │\n├─────────┴────────┴──────────┤\n│ Theme  [ Dark ▾ ]           │\n└─────────────────────────────┘'
                }
              ]
            }
          ]
        }}
        onAnswer={() => {}}
        onCancel={() => {}}
      />
    </div>
  ),
  interact: async (frame) => {
    frame.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')[0]?.click()
    await new Promise(requestAnimationFrame)
  }
})

export const previewsFocused = defineFixture({
  width: 560,
  render: () => (
    <div
      className="native-chat-appearance bg-chat-canvas p-4"
      style={nativeChatAppearanceStyle({})}
    >
      <NativeChatQuestionCard
        prompt={{
          questions: [
            {
              question: 'Which layout should the settings page use?',
              multiSelect: false,
              options: [
                {
                  label: 'Sidebar',
                  description: 'Sections listed on the left.',
                  preview:
                    '┌──────────┬───────────────────────────┐\n│ General  │ Theme      [ Dark     ▾ ] │\n│ Editor   │ Font size  [ 13         ] │\n│ Terminal │                           │\n└──────────┴───────────────────────────┘'
                },
                {
                  label: 'Tabs',
                  description: 'Sections as tabs across the top.',
                  preview:
                    '┌─────────┬────────┬──────────┐\n│ General │ Editor │ Terminal │\n├─────────┴────────┴──────────┤\n│ Theme  [ Dark ▾ ]           │\n└─────────────────────────────┘'
                }
              ]
            }
          ]
        }}
        onAnswer={() => {}}
        onCancel={() => {}}
      />
    </div>
  ),
  interact: async (frame) => {
    frame.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')[0]?.click()
    frame.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')[0]?.focus()
    await new Promise(requestAnimationFrame)
  }
})
