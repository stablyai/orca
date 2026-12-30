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

// Neon nearly at the point where its agent compacts on its own.
const neonUsage = summarizeContextUsage({
  usedTokens: 488_900,
  windowTokens: 512_000,
  autoCompactAtTokens: 512_000,
  percentage: 95,
  estimated: true,
  categories: []
})

export const neonAutoCompact = defineFixture({
  ...deferredTools,
  render: () => (
    <div className="flex h-56 items-end justify-end bg-background p-4">
      <NativeChatContextUsageRing usage={neonUsage} />
    </div>
  )
})

const claudeUsage = summarizeContextUsage({
  usedTokens: 142_000,
  windowTokens: 200_000,
  autoCompactAtTokens: 167_000,
  percentage: 71,
  estimated: false,
  categories: [
    { id: 'system_prompt', name: 'System prompt', tokens: 4_100 },
    { id: 'system_tools', name: 'System tools', tokens: 8_900 },
    { id: 'memory_files', name: 'Memory files', tokens: 5_700 },
    { id: 'messages', name: 'Messages', tokens: 123_300 },
    { id: 'free_space', name: 'Free space', tokens: 25_000 },
    { id: 'autocompact_buffer', name: 'Autocompact buffer', tokens: 33_000 }
  ]
})

export const claudeAutoCompact = defineFixture({
  ...deferredTools,
  render: () => (
    <div className="flex h-96 items-end justify-end bg-background p-4">
      <NativeChatContextUsageRing usage={claudeUsage} />
    </div>
  )
})
