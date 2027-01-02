import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { NativeChatPinnedPromptButtons } from './NativeChatPinnedPromptButtons'

const prompts = [
  { id: 'log', label: 'Board Log', prompt: '/board-log' },
  { id: 'timecard', label: 'Weekly Timecard', prompt: '/weekly-timecard for this week' },
  { id: 'invoice', label: 'Monthly Invoice', prompt: '/monthly-invoice' }
]
const long = {
  id: 'long',
  label: 'Summarize every open pull request in this project',
  prompt: 'Summarize them.'
}

export const ready = defineFixture({
  width: 720,
  render: () => (
    <NativeChatPinnedPromptButtons prompts={prompts} disabled={false} onSend={() => {}} />
  )
})
export const narrow = defineFixture({
  width: 320,
  render: () => (
    <NativeChatPinnedPromptButtons
      prompts={[...prompts, long]}
      disabled={false}
      onSend={() => {}}
    />
  )
})
export const held = defineFixture({
  width: 720,
  render: () => (
    <NativeChatPinnedPromptButtons
      prompts={prompts}
      disabled
      blockedReason="Reconnecting to the server"
      onSend={() => {}}
    />
  )
})
