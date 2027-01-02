import { setRendererUiLanguage } from '@/i18n/i18n'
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

const localizedBreakdown = summarizeContextUsage({
  usedTokens: 400,
  windowTokens: 1_000,
  percentage: 40,
  estimated: false,
  categories: [
    { id: 'free_space', name: 'Free space', tokens: 600 },
    { id: 'messages', name: 'Messages', tokens: 300 },
    { name: 'Provider detail', tokens: 100 },
    { id: 'mcp_tools_deferred', name: 'MCP tools (deferred)', tokens: 75, deferred: true }
  ]
})

export const localizedZh = defineFixture({
  ...deferredTools,
  render: () => (
    <div className="flex h-96 items-end justify-end bg-background p-4">
      <NativeChatContextUsageRing usage={localizedBreakdown} />
    </div>
  ),
  interact: async (frame) => {
    await setRendererUiLanguage('zh')
    await deferredTools.interact?.(frame)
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

export const withCompact = defineFixture({
  width: 360,
  render: () => (
    <div className="flex h-[28rem] items-end justify-end bg-background p-4">
      <NativeChatContextUsageRing usage={usage} onCompact={() => {}} />
    </div>
  ),
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('button[data-native-chat-context-usage]')?.click()
  }
})

const longBreakdown = summarizeContextUsage({
  usedTokens: 912_000,
  windowTokens: 1_000_000,
  percentage: 91.2,
  estimated: false,
  categories: [
    { name: 'System prompt', tokens: 4_100 },
    { name: 'System tools', tokens: 8_900 },
    { name: 'MCP tools', tokens: 61_000 },
    { name: 'MCP instructions', tokens: 3_200 },
    { name: 'Custom agents', tokens: 2_400 },
    { name: 'Memory files', tokens: 5_700 },
    { name: 'Skills', tokens: 6_300 },
    { name: 'Messages', tokens: 787_400 },
    { name: 'Free space', tokens: 55_000 },
    { name: 'Autocompact buffer', tokens: 33_000 },
    ...['github', 'linear', 'slack', 'notion', 'sentry', 'figma'].map((server, index) => ({
      name: `mcp__${server}`,
      tokens: 40_000 - index * 4_000,
      deferred: true as const
    }))
  ]
})

/** More rows than the card's height cap: they scroll, and Compact stays below them. */
export const withCompactScrolling = defineFixture({
  ...withCompact,
  render: () => (
    <div className="flex h-[34rem] items-end justify-end bg-background p-4">
      <NativeChatContextUsageRing usage={longBreakdown} onCompact={() => {}} />
    </div>
  )
})
