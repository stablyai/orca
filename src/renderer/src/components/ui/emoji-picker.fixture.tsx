import { defineFixture } from '../../component-fixtures/component-fixture'
import { EmojiPicker } from './emoji-picker'

export const defaultCard = defineFixture({
  width: 340,
  render: () => (
    <div className="overflow-hidden rounded-md border border-border">
      <EmojiPicker
        height={340}
        onSelect={() => {}}
        searchPlaceholder="Search emoji"
        selectedEmoji="🚀"
        showPreview
      />
    </div>
  )
})

export const compact = defineFixture({
  width: 280,
  render: () => (
    <div className="rounded-md border border-border bg-popover p-2">
      <EmojiPicker
        compact
        height={220}
        onSelect={() => {}}
        searchPlaceholder="Search emoji"
        selectedEmoji="❤️"
      />
    </div>
  )
})
