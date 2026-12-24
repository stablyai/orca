import { useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItemQuestionShape } from '../../../../../shared/bots/bot-item-ask'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import {
  botItemHeldAnswer,
  botItemHeldAnswerIsReply,
  type BotItemHeldAnswer
} from '../../../../../shared/bots/bot-item-held-answers'
import { BotItemQuestionStep } from './BotItemQuestionStep'
import type { BotItemQuestionSteps, BotItemQuickReplyActions } from './use-bot-item-question-steps'

const two: BotItemQuestionShape = {
  body: '',
  decisions: [
    {
      question: 'Ship the new sidebar to everyone?',
      replies: [
        { label: 'Ship it', recommended: true },
        { label: 'Beta first', recommended: false }
      ]
    },
    {
      question: 'Keep the old layout as an option?',
      replies: [
        { label: 'Yes, for a month', recommended: true },
        { label: 'No', recommended: false }
      ]
    }
  ]
}
const four: BotItemQuestionShape = {
  body: '',
  decisions: [
    ...two.decisions,
    {
      question: 'Who reviews the follow-up?',
      replies: [
        { label: 'Design', recommended: false },
        { label: 'Me', recommended: true }
      ]
    },
    {
      question: 'When should it go out?',
      replies: [
        { label: 'Today', recommended: false },
        { label: 'Next release', recommended: true },
        { label: 'After the beta', recommended: false }
      ]
    }
  ]
}
const long: BotItemQuestionShape = {
  body: '',
  decisions: [
    {
      question:
        'Ship the new sidebar to everyone now that the checks are green and both reviews passed on the same build?',
      replies: [
        { label: 'Ship it', recommended: true },
        { label: 'Beta first', recommended: false }
      ]
    },
    two.decisions[1]!
  ]
}
// A long answer: its label is cut short, and the answer wraps to 2 lines at most.
const longAnswer: BotItemQuestionShape = {
  body: '',
  decisions: [
    {
      question: long.decisions[0]!.question,
      replies: [
        {
          label: 'Beta first, then everyone after two weeks of feedback from the testers',
          recommended: false
        },
        { label: 'Ship it', recommended: true }
      ]
    },
    two.decisions[1]!
  ]
}
// A question with no quick replies: answered in your own words.
const ownWords: BotItemQuestionShape = {
  body: '',
  decisions: [two.decisions[0]!, { question: 'Anything to tell the testers?', replies: [] }]
}

const actions: BotItemQuickReplyActions = {
  send: () => {},
  edit: () => {},
  restore: () => true,
  type: () => {},
  otherDraftsScope: (askId) => `bot-item-other:fixture:${askId}`
}

/** The card with its picks kept here, so a fixture's clicks pick, swap and reopen as in the app.
 *  `answered`: lines a posted comment, or a send on its way, answered. */
function Card({
  bot,
  shape,
  picked,
  answered = shape.decisions.map(() => null)
}: {
  bot?: Bot
  shape: BotItemQuestionShape
  picked: readonly (string | BotItemHeldAnswer | null)[]
  answered?: readonly (string | null)[]
}): React.JSX.Element {
  const [picks, setPicks] = useState(() =>
    picked.map((pick) => (typeof pick === 'string' ? botItemHeldAnswer(pick) : pick))
  )
  const [checks, setChecks] = useState<readonly (ReadonlySet<string> | undefined)[]>(() =>
    shape.decisions.map(() => undefined)
  )
  const [drafts, setDrafts] = useState<readonly string[]>(() => shape.decisions.map(() => ''))
  const [reopened, setReopened] = useState<number | null>(null)
  const [skipped, setSkipped] = useState<readonly number[]>([])
  const lines = shape.decisions.flatMap((_, index) => (answered[index] ? [] : [index]))
  const steps: BotItemQuestionSteps = {
    askId: 'q1',
    shape,
    picks: picks.map((pick, index) => (lines.includes(index) ? pick : null)),
    lines,
    pick: (index, words) => {
      setReopened((at) => (at === index ? null : at))
      setSkipped((at) => at.filter((line) => line !== index))
      setPicks((previous) =>
        previous.map((held, at) => {
          if (at !== index) {
            return held
          }
          if (!words) {
            return null
          }
          return botItemHeldAnswerIsReply(held, words) ? held : botItemHeldAnswer(words)
        })
      )
      return null
    },
    bind: () => {},
    reopened,
    reopen: setReopened,
    skipped,
    skip: (index, on) =>
      setSkipped((at) => [...at.filter((line) => line !== index), ...(on ? [index] : [])]),
    send: (override) => {
      const posting = picks.map((pick, at) =>
        override && at === override.index
          ? override.words
            ? botItemHeldAnswer(override.words)
            : null
          : pick
      )
      return posting.some(Boolean) ? 'sent' : lines.length > 0 ? 'empty' : 'none'
    },
    sending: false
  }
  return (
    <div className="bg-card px-3.5 py-3">
      <BotItemQuestionStep
        bot={bot}
        shape={shape}
        answered={answered}
        steps={steps}
        actions={actions}
        drafts={drafts}
        onDraftChange={(index, words) =>
          setDrafts((previous) => previous.map((draft, at) => (at === index ? words : draft)))
        }
        checks={checks}
        onChecksChange={(index, next) =>
          setChecks((previous) =>
            previous.map((checked, at) => (at === index ? next(checked) : checked))
          )
        }
        onDropLine={(index) => {
          setDrafts((previous) => previous.map((draft, at) => (at === index ? '' : draft)))
          setChecks((previous) =>
            previous.map((checked, at) => (at === index ? undefined : checked))
          )
        }}
      />
    </div>
  )
}

const none = (shape: BotItemQuestionShape) => shape.decisions.map(() => null)

export const twoNone = defineFixture({
  width: 300,
  render: () => <Card shape={two} picked={none(two)} />
})
export const twoPartial = defineFixture({
  width: 300,
  render: () => <Card shape={two} picked={['Ship it', null]} />
})
export const twoAll = defineFixture({
  width: 300,
  render: () => <Card shape={two} picked={['Beta first', 'No']} />
})
export const twoPartialWide = defineFixture({
  width: 600,
  render: () => <Card shape={two} picked={['Ship it', null]} />
})
export const fourNone = defineFixture({
  width: 300,
  render: () => <Card shape={four} picked={none(four)} />
})
export const fourPartial = defineFixture({
  width: 300,
  render: () => <Card shape={four} picked={['Ship it', null, 'Me', null]} />
})
export const fourAll = defineFixture({
  width: 300,
  render: () => <Card shape={four} picked={['Ship it', 'No', 'Design', 'After the beta']} />
})
export const fourNoneWide = defineFixture({
  width: 600,
  render: () => <Card shape={four} picked={none(four)} />
})
export const fourPartialWide = defineFixture({
  width: 600,
  render: () => <Card shape={four} picked={['Ship it', null, 'Me', null]} />
})
export const fourAllWide = defineFixture({
  width: 600,
  render: () => <Card shape={four} picked={['Ship it', 'No', 'Design', 'After the beta']} />
})
// The first question skipped: it folds to "Skipped" (click to undo) and the next shows.
export const skippedFirst = defineFixture({
  width: 300,
  render: () => <Card shape={four} picked={[null, 'No', null, null]} />,
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('button[aria-label="Skip this question"]')?.click()
  }
})
// A long question folds to a short label before its answer.
export const longFolded = defineFixture({
  width: 300,
  render: () => <Card shape={long} picked={['Beta first', null]} />
})
export const longFoldedWide = defineFixture({
  width: 600,
  render: () => <Card shape={long} picked={['Beta first', null]} />
})
// A folded pick reopened by Change: its line shows its rows again.
export const reopened = defineFixture({
  width: 300,
  render: () => <Card shape={two} picked={['Beta first', null]} />,
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('button[aria-label$="Change answer"]')?.click()
  }
})
// A ~200-character typed answer at the narrowest pane: 2 lines then an ellipsis; Change (focused) stays.
export const longTypedAnswer = defineFixture({
  width: 300,
  render: () => (
    <Card
      shape={two}
      picked={[
        'Ship it to the beta group first, then to everyone after two weeks, but only if the crash rate stays under the current release and support has the new help article ready before the wider rollout.',
        null
      ]}
    />
  ),
  interact: (frame) => {
    frame
      .querySelector<HTMLButtonElement>('button[aria-label$="Change answer"]')
      ?.focus({ focusVisible: true })
  }
})
// A line answered, or sent and on its way, folds and stays; the count is of all lines.
export const oneSent = defineFixture({
  width: 300,
  render: () => (
    <Card shape={four} picked={[null, 'No', null, null]} answered={['Ship it', null, null, null]} />
  )
})
export const typeYourAnswer = defineFixture({
  width: 300,
  render: () => <Card shape={ownWords} picked={['Ship it', null]} />
})
// The keyboard ring on Send.
export const sendFocused = defineFixture({
  width: 300,
  render: () => <Card shape={four} picked={['Ship it', null, 'Me', null]} />,
  interact: (frame) => {
    const buttons = [...frame.querySelectorAll<HTMLButtonElement>('button')]
    buttons.at(-1)?.focus({ focusVisible: true })
  }
})
export const longAnswerFolded = defineFixture({
  width: 300,
  render: () => (
    <Card
      shape={longAnswer}
      picked={['Beta first, then everyone after two weeks of feedback from the testers', null]}
    />
  )
})
// A typed answer held with a screenshot and a file: they show under its folded line.
const STORE = '/tmp/agent-session-attachments/0123abcd-0123-4567-89ab-0123456789ab'
export const heldWithFiles = defineFixture({
  width: 300,
  render: () => (
    <Card
      shape={ownWords}
      picked={[
        botItemHeldAnswer(`Beta first, see [Image #1] and @${STORE}/notes.txt`, [
          `${STORE}/screenshot.png`
        ]),
        null
      ]}
    />
  )
})

const multiPair: BotItemQuestionShape = {
  body: '',
  decisions: [
    {
      question: 'Which workspaces should I remove?',
      multi: true,
      replies: [
        { label: 'Workspace A', recommended: true },
        { label: 'Workspace B', recommended: false },
        { label: 'Workspace C', recommended: false }
      ]
    },
    two.decisions[1]!
  ]
}

export const multiFirst = defineFixture({
  width: 300,
  render: () => <Card shape={multiPair} picked={none(multiPair)} />,
  interact: (frame) => {
    const rows = [...frame.querySelectorAll<HTMLElement>('button[aria-pressed]')]
    rows[0]?.click()
    rows[2]?.click()
  }
})
export const multiLast = defineFixture({
  width: 300,
  render: () => <Card shape={multiPair} picked={[null, 'Yes, for a month']} />,
  interact: (frame) => {
    const rows = [...frame.querySelectorAll<HTMLElement>('button[aria-pressed]')]
    rows[0]?.click()
    rows[1]?.click()
  }
})

const longOptionDecision = {
  question: 'How should we roll out the new sidebar?',
  replies: [
    {
      label: 'Start with a small beta group',
      detail: 'Give testers a week to report issues before opening up the rollout.',
      recommended: true
    },
    {
      label:
        'Wait for the next scheduled release and announce the new sidebar with the rest of the changes in the release notes',
      recommended: false
    },
    { label: 'Ship today', recommended: false }
  ]
}
const longOptionsShape: BotItemQuestionShape = { body: '', decisions: [longOptionDecision] }
const longOptionsMultiShape: BotItemQuestionShape = {
  body: '',
  decisions: [{ ...longOptionDecision, multi: true }]
}

export const longOptions = defineFixture({
  width: 300,
  render: () => <Card shape={longOptionsShape} picked={[longOptionDecision.replies[1]!.label]} />,
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('button[aria-label$="Change answer"]')?.click()
  }
})
export const longOptionsWide = defineFixture({ ...longOptions, width: 600 })
export const longOptionsMulti = defineFixture({
  width: 300,
  render: () => <Card shape={longOptionsMultiShape} picked={none(longOptionsMultiShape)} />,
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('button[aria-pressed]')?.click()
  }
})
export const longOptionsMultiWide = defineFixture({ ...longOptionsMulti, width: 600 })

// Other… reads `@` in the item bot's room: the bot list open over the field.
const mentionOwner = makeTestBot({ id: 'owner-1', name: 'Atlas', folder: 'atlas' })
const mentionDesigner = makeTestBot({ id: 'designer-1', name: 'Designer', folder: 'designer' })
export const otherMentionOpen = defineFixture({
  width: 300,
  setup: () => stubBots([mentionOwner, mentionDesigner]),
  render: () => <Card bot={mentionOwner} shape={two} picked={none(two)} />,
  interact: (frame) => {
    const field = frame.querySelector<HTMLTextAreaElement>('textarea')!
    field.focus()
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    setter.call(field, '@des')
    field.setSelectionRange(4, 4)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }
})
