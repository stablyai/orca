import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { NativeChatMessageList } from '../../NativeChatMessageList'
import { nativeChatAppearanceStyle } from '../../appearance/native-chat-appearance-style'
import type { NativeChatBlock } from '../../../../../../shared/native-chat/native-chat-types'

const command = (cmd: string, output: string, isError = false): NativeChatBlock[] => [
  { type: 'tool-call', name: 'Bash', state: 'completed', input: { command: cmd } },
  { type: 'tool-result', output, isError }
]

const blocks: NativeChatBlock[] = [
  { type: 'text', text: '我先检查设置，再运行 tests。' },
  ...command('echo "检查设置"', '设置正常，直接返回结果'),
  ...command('grep "错误" 日志.txt', '没有找到文件', true),
  {
    type: 'text',
    text: '**已完成 Settings 页面。**直接打开「常规」，选择 `默认字体`，然后运行 `npm test`。\n\n- 中文与 English 混排\n- 关闭、复制、骨架\n\n```sh\n# 检查直接返回的结果\nnpm test\n```'
  }
]

export const mixedText = defineFixture({
  width: 620,
  render: () => (
    <div
      className="native-chat-appearance flex h-[480px] flex-col bg-chat-canvas"
      style={nativeChatAppearanceStyle(null)}
    >
      <NativeChatMessageList
        session={{
          messages: [
            {
              id: 'ask',
              role: 'user',
              source: 'transcript',
              timestamp: 1_800_000_000_000,
              blocks: [{ type: 'text', text: '请检查 Settings 页面的中文字体' }]
            },
            {
              id: 'answer',
              role: 'assistant',
              source: 'transcript',
              timestamp: 1_800_000_060_000,
              blocks
            }
          ],
          agent: 'claude',
          sessionId: 'fixture',
          status: 'ready',
          readPhase: 'ready',
          hasMore: false,
          loadingEarlier: false,
          olderHistoryGeneration: 0,
          loadEarlier: async () => 'applied'
        }}
        isWorking={false}
        expandSignal={true}
      />
    </div>
  )
})
