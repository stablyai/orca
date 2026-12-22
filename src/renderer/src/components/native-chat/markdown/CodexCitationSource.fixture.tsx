import { defineFixture } from '../../../component-fixtures/component-fixture'
import { NativeChatMarkdown } from './NativeChatMarkdown'

export const webSource = defineFixture({
  width: 900,
  render: () => (
    <div className="native-chat-appearance bg-background p-4 text-chat-foreground">
      <NativeChatMarkdown
        content={
          'Source spreadsheet: :codex-file-citation{path="https://docs.google.com/spreadsheets/d/example-sheet/edit?gid=42#gid=42" purpose="source"}\n\nCompared 74 spreadsheet rows, 48 contract codes and 16 message families.'
        }
      />
    </div>
  )
})
