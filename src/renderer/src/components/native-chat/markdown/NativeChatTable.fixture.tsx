import { defineFixture } from '../../../component-fixtures/component-fixture'
import { NativeChatMarkdown } from './NativeChatMarkdown'
import { NativeChatTableProvider } from './NativeChatTable'

function sample(count: number) {
  const content = [
    'Here are the latest readings from the coastal stations.',
    '',
    '| Station | Region | Sensor | Depth | Temperature | Salinity | Battery | Interval | Status |',
    '| :--- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |',
    ...Array.from(
      { length: count },
      (_, i) =>
        `| **Buoy ${i + 1}** | ${i % 2 ? 'West' : 'East'} | \`CT-${100 + i}\` | ${10 + i} m | 18 °C | 35 ppt | 92% | 5 min | Online |`
    )
  ].join('\n')
  return (
    <div className="native-chat-appearance bg-background p-4 text-sm text-chat-foreground">
      <NativeChatTableProvider>
        <NativeChatMarkdown tableActions rowKey="stations" content={content} variant="document" />
      </NativeChatTableProvider>
    </div>
  )
}

export const narrow = defineFixture({
  width: 410,
  render: () => sample(4),
  interact(frame) {
    frame.querySelector<HTMLButtonElement>('[aria-label="Expand table"]')?.focus()
  }
})

export const expanded = defineFixture({
  width: 410,
  render: () => sample(40),
  async interact(frame) {
    frame.querySelector<HTMLButtonElement>('[aria-label="Expand table"]')?.click()
    await new Promise(requestAnimationFrame)
    const scroller = document.querySelector('[role="dialog"] .overflow-auto')
    if (scroller) {
      scroller.scrollTop = 280
    }
  }
})
