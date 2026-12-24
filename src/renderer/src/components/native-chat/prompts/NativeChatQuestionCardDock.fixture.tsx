import { defineFixture } from '../../../component-fixtures/component-fixture'
import { nativeChatAppearanceStyle } from '../appearance/native-chat-appearance-style'
import { NativeChatComposer } from '../composer/NativeChatComposer'
import { NativeChatDock, NativeChatDockTranscript } from '../pane/dock/NativeChatDock'
import { NativeChatQuestionCard } from './NativeChatQuestionCard'

// The question from the report, ending in a marker so a clipped tail is unmistakable.
const LONG_QUESTION =
  'tools/ci/check-openapi-breaking-changes.sh:27 — a reviewer (‼️ Must do): the sign-off files api/breaking-changes/{customer-facing,mobile}.md are passed whole to oasdiff --err-ignore, so a line signed off months ago keeps allowing the same break on that endpoint today. Should I narrow the ignore file to the exact rule ids this change needs, or keep the whole-file sign-off and add a comment explaining why? — end of question.'

const CONTEXT_OPTIONS = [
  {
    label: 'Narrow the ignore file (Recommended)',
    description:
      'Sign off only the specific rule ids this PR needs, so older exceptions stop masking unrelated breaks.'
  },
  {
    label: 'Keep the whole-file sign-off',
    description:
      'Leave oasdiff --err-ignore untouched and add an inline comment explaining the existing scope.'
  },
  {
    label: 'Split by release milestone',
    description: 'Group exceptions by release so expired entries can be pruned after each cut.'
  },
  {
    label: 'Ask the reviewer first',
    description: 'Post a short summary on the thread before changing the CI script.'
  }
]

// An async question leaves the composer below it, so both share what the transcript leaves.
const RELEASE_QUESTION =
  'Publish the 4.2 docs (https://example.com/docs/pull/128)? They drop the visible Retry button from the guide; failed uploads would then be retried from the command line or by an agent. Readers will notice this change, so it needs your approval before the release notes go out.'

const RELEASE_OPTIONS = [
  { label: 'Publish the 4.2 docs' },
  { label: 'Keep the Retry button and publish' },
  { label: 'Hold until the next release' }
]

function SampleTranscript({ detailed = false }: { detailed?: boolean }) {
  return (
    // Reversed so it stays at its latest line as the dock takes room, as the app's transcript does.
    <div className="scrollbar-sleek flex min-h-0 flex-1 flex-col-reverse overflow-y-auto text-sm text-chat-foreground">
      <div className="mx-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-3 px-4 pt-6 pb-5">
        {detailed ? (
          <>
            <div className="self-end rounded-xl bg-foreground/8 px-3 py-2 text-chat-foreground-strong">
              Can you check the OpenAPI CI check and recommend how we should handle the reviewer
              comment?
            </div>
            <div className="flex flex-col gap-2">
              <p className="font-medium text-chat-foreground-strong">
                Findings from tools/ci/check-openapi-breaking-changes.sh
              </p>
              <p>
                Both sign-off files are passed directly to oasdiff --err-ignore without scoping to
                individual rule ids. Two historical entries from Q3 still suppress breaking changes
                on the billing endpoints.
              </p>
              <p>
                Recommendation: narrow the ignore file to exact rule ids so unrelated regressions
                fail CI immediately while keeping this PR unblocked.
              </p>
            </div>
          </>
        ) : (
          <p className="text-muted-foreground">Here is the draft for the OpenAPI change.</p>
        )}
      </div>
    </div>
  )
}

// The card in a dock, in panes short enough that it runs out of room: a tall question, four
// described options and free input. The dock takes the pane's remaining height, as it does in the
// app, so the fit sees the room the pane really has.
function ConstrainedPane({
  width,
  height,
  question = LONG_QUESTION,
  detailed = false,
  options,
  composer = false
}: {
  width: number
  height: number
  question?: string
  detailed?: boolean
  options?: { label: string; description?: string }[]
  composer?: boolean
}) {
  return (
    <div
      data-native-chat-root="true"
      className="native-chat-appearance flex flex-col overflow-hidden bg-chat-pane"
      style={{ ...nativeChatAppearanceStyle({}), width, height }}
    >
      <NativeChatDockTranscript>
        <SampleTranscript detailed={detailed} />
      </NativeChatDockTranscript>
      <NativeChatDock>
        <NativeChatQuestionCard
          prompt={{
            questions: [
              {
                question,
                multiSelect: false,
                options:
                  options ??
                  (detailed
                    ? CONTEXT_OPTIONS
                    : [
                        {
                          label: 'Narrow the ignore file',
                          description: 'Sign off only the rule ids this needs.'
                        },
                        {
                          label: 'Keep the whole sign-off',
                          description: 'Add a comment on why it stays.'
                        },
                        {
                          label: 'Ask the reviewer first',
                          description: 'Post a thread before editing.'
                        },
                        { label: 'Something else', description: 'Type another approach below.' }
                      ])
              }
            ]
          }}
          onAnswer={() => {}}
          onCancel={() => {}}
          onCollapse={() => {}}
          // The card takes focus as it opens, so the digits and arrows below reach it.
          shouldFocus
        />
        {composer ? (
          <NativeChatComposer
            terminalTabId="question-dock-fixture-tab"
            paneKey="question-dock-fixture-pane"
            targetPtyId={null}
            agent="claude"
          />
        ) : null}
      </NativeChatDock>
    </div>
  )
}

export const conversationWithQuestion = defineFixture({
  width: 680,
  render: () => (
    <ConstrainedPane
      width={680}
      height={560}
      question="How would you like to handle the OpenAPI breaking-change sign-off files?"
      detailed
    />
  )
})

export const splitPaneWithQuestion = defineFixture({
  width: 520,
  render: () => (
    <ConstrainedPane
      width={520}
      height={420}
      question="How would you like to handle the OpenAPI breaking-change sign-off files?"
      detailed
    />
  )
})

export const longQuestionAboveComposer = defineFixture({
  width: 640,
  render: () => (
    <ConstrainedPane
      width={640}
      height={500}
      question={RELEASE_QUESTION}
      options={RELEASE_OPTIONS}
      detailed
      composer
    />
  )
})

export const constrainedDock = defineFixture({
  width: 380,
  render: () => <ConstrainedPane width={380} height={312} />
})

export const tinyDock = defineFixture({
  width: 220,
  render: () => <ConstrainedPane width={220} height={200} />
})

export const longQuestionScrolledToReply = defineFixture({
  width: 380,
  render: () => <ConstrainedPane width={380} height={312} />,
  interact(frame) {
    const reply = frame.querySelector('textarea')
    const pane = frame.querySelector('[data-native-chat-root]')
    if (!reply || !pane) {
      throw new Error('The question should offer a typed reply.')
    }
    reply.scrollIntoView({ block: 'center', behavior: 'instant' })
    const replyBounds = reply.getBoundingClientRect()
    const paneBounds = pane.getBoundingClientRect()
    if (
      replyBounds.height === 0 ||
      replyBounds.top < paneBounds.top ||
      replyBounds.bottom > paneBounds.bottom
    ) {
      throw new Error('Scrolling should bring the reply fully into the constrained pane.')
    }
  }
})
