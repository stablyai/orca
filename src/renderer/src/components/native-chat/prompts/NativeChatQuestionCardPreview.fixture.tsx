import { defineFixture } from '../../../component-fixtures/component-fixture'
import { NativeChatQuestionCard } from './NativeChatQuestionCard'
import { nativeChatAppearanceStyle } from '../appearance/native-chat-appearance-style'

export const markdown = defineFixture({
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
              question: 'How should sessions be stored?',
              multiSelect: false,
              options: [
                {
                  label: 'Redis',
                  description: 'Sessions live in memory with a TTL.',
                  preview:
                    '### Redis sessions\n\n**Fast** reads, and expired sessions clean themselves up without a sweeper job, so the API never touches the primary database on a request.\n\n- Needs a Redis instance\n- Sessions are lost on a full flush\n\n| Read | Write |\n| --- | --- |\n| 1 ms | 2 ms |\n\n```ts\nawait redis.set(`session:${id}`, JSON.stringify(session), { EX: 3600 })\n```\n\nセッションはメモリ上に保存され、有効期限が切れると自動的に削除されるため、定期的なクリーンアップ処理は必要ありません。'
                },
                { label: 'Postgres', description: 'Sessions live in a table.' }
              ]
            }
          ]
        }}
        onAnswer={() => {}}
        onCancel={() => {}}
      />
    </div>
  ),
  interact: async (frame) => {
    frame.querySelectorAll<HTMLButtonElement>('[data-native-chat-question-option]')[0]?.click()
    await new Promise(requestAnimationFrame)
  }
})
