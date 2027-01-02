import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { NativeChatPastedTextCard } from './NativeChatPastedTextCard'

const SAMPLE_HANDOFF = [
  '# Neighborhood Monster: Brainstorming Handoff',
  '',
  'Date: 2027-01-02',
  '',
  '## Concept',
  'Explore everyday places around the neighborhood and befriend monsters that live there.',
  '',
  '## Locations',
  '- Home (bedside dust sprite)',
  '- Convenience store (rice-ball spirit)',
  '- Playground (wind swing monster)',
  '- School (eraser goblin)',
  '',
  '## Open Questions',
  '1. What is the single most fun moment?',
  '2. Can players befriend monsters through mini-games instead of only battles?'
].join('\n')

const SAMPLE_LOG = Array.from({ length: 42 }, (_, i) =>
  i === 0
    ? 'TypeError: Cannot read properties of undefined (reading "sessionId")'
    : `    at step${i} (src/main/session.ts:${100 + i}:12)`
).join('\n')

export const composerRow = defineFixture({
  width: 560,
  render: () => (
    <div className="native-chat-appearance bg-chat-pane p-4">
      <div className="rounded-xl border border-chat-composer-border bg-chat-composer-surface p-2 shadow-xs">
        <div className="mb-2 flex flex-wrap gap-2 px-1 pt-1.5">
          <NativeChatPastedTextCard
            text={SAMPLE_HANDOFF}
            onUpdate={() => {}}
            onRemove={() => {}}
            onMoveToMessage={() => {}}
          />
          <NativeChatPastedTextCard
            text={SAMPLE_LOG}
            onUpdate={() => {}}
            onRemove={() => {}}
            onMoveToMessage={() => {}}
          />
        </div>
        <div className="px-2 py-2 text-sm text-chat-foreground-faint">Reply</div>
      </div>
    </div>
  )
})

export const editDialog = defineFixture({
  width: 720,
  render: () => (
    <div className="native-chat-appearance bg-chat-pane p-4">
      <NativeChatPastedTextCard
        text={SAMPLE_HANDOFF}
        onUpdate={() => {}}
        onRemove={() => {}}
        onMoveToMessage={() => {}}
      />
    </div>
  ),
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('[data-composer-pasted-text] > button')?.click()
  }
})
