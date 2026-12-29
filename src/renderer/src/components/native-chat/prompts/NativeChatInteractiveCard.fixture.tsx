import { defineFixture } from '../../../component-fixtures/component-fixture'
import { NativeChatInteractiveCard } from './NativeChatInteractiveCard'
import { nativeChatAppearanceStyle } from '../appearance/native-chat-appearance-style'
import { NativeChatFileLinkExistenceContext } from '../links/actions/native-chat-file-link-existence'
import { NativeChatLinkClickContext } from '../links/actions/native-chat-link-click-context'
import type { NativeChatInteractiveSend } from '../session/terminal/send/use-native-chat-interactive-send'

const send: NativeChatInteractiveSend = {
  sendAnswer: () => ({ settleAfterMs: 0 }),
  sendRaw: () => {},
  sendRawVerified: async () => true,
  cancelPending: () => {},
  cancelAsk: async () => true,
  cancel: () => {}
}

const linkSnapshot = {
  check: (link: { pathText: string }) =>
    link.pathText === 'src/main/pi/omp-plan-review-source.ts' ||
    link.pathText === '/tmp/plan-mock.html',
  peek: () => false
}

const linkExistence = {
  watch: () => ({ subscribe: () => () => {}, getSnapshot: () => linkSnapshot }),
  recheck: () => {}
}

const preventLinkDefault = (event: { preventDefault: () => void }): void => event.preventDefault()

// A terminal-backed plan review: the card the terminal view shows above the composer.
export const terminalPlanLinks = defineFixture({
  width: 720,
  render: () => (
    <NativeChatFileLinkExistenceContext.Provider value={linkExistence}>
      <NativeChatLinkClickContext value={preventLinkDefault}>
        <div
          className="native-chat-appearance bg-chat-canvas p-4"
          style={nativeChatAppearanceStyle({})}
        >
          <NativeChatInteractiveCard
            card={{
              kind: 'approval',
              approval: {
                title: 'Review proposed plan',
                description: 'Refine plan closes the review so you can send what to change.',
                subject: {
                  kind: 'plan',
                  text: '## Plan\n\n1. Read src/main/pi/omp-plan-review-source.ts and keep the plan text verbatim.\n2. Show the mock at /tmp/plan-mock.html before building.\n3. Leave src/missing/file.ts alone.'
                },
                options: [
                  { label: 'Approve', send: 'approve' },
                  { label: 'Refine plan', send: 'refine' }
                ]
              }
            }}
            send={send}
            onDismiss={() => {}}
          />
        </div>
      </NativeChatLinkClickContext>
    </NativeChatFileLinkExistenceContext.Provider>
  )
})

// An OMP ask in a terminal-backed chat: its questions read as text and are answered in the terminal.
export const terminalOmpAsk = defineFixture({
  width: 720,
  render: () => (
    <NativeChatFileLinkExistenceContext.Provider value={linkExistence}>
      <NativeChatLinkClickContext value={preventLinkDefault}>
        <div
          className="native-chat-appearance bg-chat-canvas p-4"
          style={nativeChatAppearanceStyle({})}
        >
          <NativeChatInteractiveCard
            card={{
              kind: 'question',
              prompt: {
                questions: [
                  {
                    question: 'Which branch should the rebase start from?',
                    multiSelect: false,
                    options: [
                      { label: 'release/next, the branch the plan names', recommended: true },
                      { label: 'main', description: 'Drops the staged release commits' }
                    ]
                  },
                  {
                    question:
                      'What should happen to the worker still editing src/main/pi/omp-plan-review-source.ts?',
                    multiSelect: false,
                    options: [
                      { label: 'Stop it now and rerun it after the rebase', recommended: true },
                      { label: 'Let it finish, then rebase' }
                    ]
                  },
                  {
                    question: 'Anything else to change in the plan?',
                    multiSelect: false,
                    options: []
                  }
                ]
              }
            }}
            send={send}
            onDismiss={() => {}}
            requiresTerminal
            onAnswerInTerminal={() => {}}
          />
        </div>
      </NativeChatLinkClickContext>
    </NativeChatFileLinkExistenceContext.Provider>
  )
})
