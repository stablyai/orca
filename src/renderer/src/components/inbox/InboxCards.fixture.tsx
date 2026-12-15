import { dismissQuickReplyNavTip } from '../bots/items/BotItemQuickReplyNavTip'
import { defineFixture } from '../../component-fixtures/component-fixture'
import type { QuestionEntry } from '../../../../shared/owner-inbox/owner-inbox-entry'
import { InboxDayList } from './InboxDayList'
import { InboxPage } from './InboxPage'
import { InboxQuestionCard } from './InboxQuestionCard'
import { freeText, longTitle, withOptions } from './inbox-cards-fixture'

const done = (): Promise<void> => Promise.resolve()

const items = [withOptions, freeText, longTitle].map((entry) => ({ key: entry.id, entry }))

const SESSIONS: Record<string, string> = {
  [withOptions.id]: 'App',
  [freeText.id]: 'API',
  [longTitle.id]: 'Infra'
}

const card = ({ entry }: { entry: QuestionEntry }): React.JSX.Element => (
  <InboxQuestionCard
    key={entry.id}
    entry={entry}
    session={SESSIONS[entry.id] ?? 'App'}
    onAnswer={done}
    onDismiss={done}
  />
)

/** Questions under day headings: quick replies and the model in the header, free text, a long title. */
export const allKinds = defineFixture({
  width: 360,
  setup: dismissQuickReplyNavTip,
  render: () => (
    <div className="bg-sidebar px-2 py-3">
      <InboxDayList items={items} at={({ entry }) => entry.createdAt} render={card} />
    </div>
  )
})

/** The panel with its header and what waits in it. */
export const panel = defineFixture({
  width: 360,
  setup: dismissQuickReplyNavTip,
  render: () => (
    <div className="bg-sidebar">
      <InboxPage
        items={items}
        at={({ entry }) => entry.createdAt}
        render={card}
        empty="Nothing is waiting for you across your workspaces."
      />
    </div>
  )
})
