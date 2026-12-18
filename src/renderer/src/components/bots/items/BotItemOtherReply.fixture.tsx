import { defineFixture } from '../../../component-fixtures/component-fixture'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import {
  getDefaultSettings,
  getDefaultVoiceSettings
} from '../../../../../shared/orca-profiles/constants'
import { BotItemCommentCard } from './BotItemCommentCard'

const bot = { ...fixtureCos, name: 'Release helper' }
const item = makeTestBotItem(571, { title: 'Prepare the release notes', status: 'needs_you' })
const defaults = getDefaultSettings('/home/fixture')

function PendingQuestion(): React.JSX.Element {
  return (
    <div className="bg-sidebar px-4 py-3">
      <BotItemCommentCard
        bot={bot}
        item={item}
        entry={{
          waiting: true,
          event: {
            id: 'review-question',
            kind: 'commented',
            actor: { kind: 'bot', botId: bot.id, chatId: 'chat-home' },
            at: new Date(2026, 10, 20, 14, 58).getTime(),
            data: {
              text: 'The release note draft is ready.',
              ask: {
                context: 'Both drafts include the same screenshots and release date.',
                questions: [
                  {
                    prompt: 'Which draft should we publish?',
                    options: [
                      { label: 'Lead with faster startup' },
                      { label: 'Lead with the review flow' },
                      { label: 'Revise both drafts' }
                    ],
                    recommended: 0
                  }
                ]
              }
            }
          }
        }}
        quickReplies={{
          send: () => {},
          edit: () => {},
          restore: () => true,
          type: () => {},
          otherDraftsScope: (askId) => `bot-item-other:fixture:${item.uid}:${askId}`
        }}
      />
    </div>
  )
}

export const otherLong = defineFixture({
  width: 340,
  interact: (frame) => {
    frame.querySelector<HTMLTextAreaElement>('textarea')?.focus()
    document.execCommand(
      'insertText',
      false,
      'Lead with the faster startup. Mention the review flow in the second paragraph and explain where to find the new controls. Use the same screenshots so readers can compare the changes against the last release. Ask the docs team to read the draft before it goes out, and use their feedback to tighten the heading and the first paragraph. Then schedule the note for the morning after the guide is published.'
    )
  },
  render: () => <PendingQuestion />
})

export const otherPasted = defineFixture({
  width: 340,
  interact: (frame) => {
    const field = frame.querySelector<HTMLTextAreaElement>('textarea')
    field?.focus()
    document.execCommand('insertText', false, 'Keep the startup draft and link to this review: ')
    const clipboardData = new DataTransfer()
    clipboardData.setData(
      'text/plain',
      'https://example.com/docs/releases/review/faster-startup-and-the-new-review-flow?draft=release-notes&view=complete\nThe draft includes the startup timings, links to the updated guide, and the review notes. Please confirm the heading, the screenshots, and the order of the sections before we send it. The last item to check is the publication date.'
    )
    if (
      field?.dispatchEvent(
        new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData })
      )
    ) {
      field.setRangeText(
        clipboardData.getData('text/plain'),
        field.selectionStart,
        field.selectionEnd,
        'end'
      )
      field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste' }))
    }
  },
  render: () => <PendingQuestion />
})

/** Other… row with voice on so the compact `NativeChatDictationButton` mounts (focus-ring checks). */
export const otherDictation = defineFixture({
  width: 340,
  store: { settings: { ...defaults, voice: { ...getDefaultVoiceSettings(), enabled: true } } },
  interact: (frame) => {
    frame
      .querySelector<HTMLButtonElement>('button[aria-label="Start dictation"]')
      ?.focus({ preventScroll: true })
  },
  render: () => <PendingQuestion />
})
