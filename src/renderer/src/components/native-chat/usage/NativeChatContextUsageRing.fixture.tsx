import { defineFixture } from '../../../component-fixtures/component-fixture'
import { summarizeContextUsage } from '../../../../../shared/native-chat/native-chat-context-usage-summary'
import { NativeChatContextUsageRing } from './NativeChatContextUsageRing'

const usage = summarizeContextUsage({
  usedTokens: 607_700,
  windowTokens: 1_000_000,
  percentage: 61,
  estimated: false,
  categories: [
    { name: 'System prompt', tokens: 4_100 },
    { name: 'System tools', tokens: 8_900 },
    { name: 'MCP tools (deferred)', tokens: 542_000, deferred: true },
    { name: 'System tools (deferred)', tokens: 17_000, deferred: true },
    { name: 'Memory files', tokens: 5_700 },
    { name: 'Messages', tokens: 589_000 },
    { name: 'Free space', tokens: 359_300 },
    { name: 'Autocompact buffer', tokens: 33_000 }
  ]
})

export const deferredTools = defineFixture({
  width: 360,
  render: () => (
    <div className="flex h-96 items-end justify-end bg-background p-4">
      <NativeChatContextUsageRing usage={usage} />
    </div>
  ),
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('button[data-native-chat-context-usage]')?.click()
  }
})

export const percentOnly = defineFixture({
  width: 360,
  render: () => (
    <div className="flex h-40 items-end justify-end bg-background p-4">
      <NativeChatContextUsageRing
        usage={summarizeContextUsage({
          usedTokens: null,
          windowTokens: null,
          percentage: 37,
          estimated: false,
          categories: []
        })}
      />
    </div>
  ),
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('button[data-native-chat-context-usage]')?.click()
  }
})

export const estimatedWithoutAutoCompact = defineFixture({
  width: 360,
  render: () => (
    <div className="flex h-48 items-end justify-end bg-background p-4">
      <NativeChatContextUsageRing
        usage={summarizeContextUsage({
          usedTokens: 372_718,
          windowTokens: 1_048_576,
          percentage: 36,
          estimated: true,
          categories: []
        })}
      />
    </div>
  ),
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('button[data-native-chat-context-usage]')?.click()
  }
})

export const autoCompactThreshold = defineFixture({
  width: 360,
  render: () => (
    <div className="flex h-48 items-end justify-end bg-background p-4">
      <NativeChatContextUsageRing
        usage={summarizeContextUsage({
          usedTokens: 372_718,
          windowTokens: 1_048_576,
          percentage: 36,
          autoCompactAtTokens: 500_000,
          estimated: true,
          categories: []
        })}
      />
    </div>
  ),
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('button[data-native-chat-context-usage]')?.click()
  }
})
