import { defineFixture } from '../../../component-fixtures/component-fixture'
import { nativeChatAppearanceStyle } from '../appearance/native-chat-appearance-style'
import { NativeChatQuestionCard } from './NativeChatQuestionCard'

export const freeText = defineFixture({
  width: 560,
  render: () => (
    <div
      className="native-chat-appearance bg-chat-canvas p-4"
      style={nativeChatAppearanceStyle({})}
    >
      <NativeChatQuestionCard
        prompt={{
          questions: [
            {
              question:
                'Another process appears to be editing the same files. Can you pause it, or tell me which files it is handling so I can avoid overlapping edits?',
              multiSelect: false,
              options: []
            }
          ]
        }}
        onAnswer={() => {}}
        onCancel={() => {}}
      />
    </div>
  )
})
