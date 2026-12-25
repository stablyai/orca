import { setRendererUiLanguage } from '@/i18n/i18n'
import { Button } from '@/components/ui/button'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { AgentSessionContextUsageCategory } from '../../../../../shared/agent-session/conversation-context/agent-session-context-usage'
import type { StructuredAgentContextUsage } from '../../../../../shared/agent-session/conversation-context/structured-agent-session-context-usage'
import { summarizeContextUsage } from '../../../../../shared/native-chat/native-chat-context-usage-summary'
import { NativeChatComposerToolbar } from '../composer/controls/NativeChatComposerToolbar'
import { NativeChatContextUsagePlaceholder } from './NativeChatContextUsagePill'
import { NativeChatContextUsageRing } from './NativeChatContextUsageRing'

type Usage = Partial<StructuredAgentContextUsage>

const summarize = (usage: Usage) =>
  summarizeContextUsage({
    usedTokens: 260_800,
    windowTokens: 512_000,
    percentage: 50.9,
    estimated: false,
    categories: [],
    ...usage
  })

const measured = (cacheReadTokens: number, freshInputTokens: number): Usage => ({
  lastRequest: { kind: 'measured', cacheReadTokens, freshInputTokens, capturedAt: 0 }
})

const settle = (ms = 300): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Opens the card, then the expandable rows at these positions. */
const openCard =
  (language: 'en' | 'zh', ...expand: number[]) =>
  async (frame: HTMLElement): Promise<void> => {
    // The page is shared, so an earlier fixture's language would otherwise carry over.
    await setRendererUiLanguage(language)
    frame.querySelector<HTMLButtonElement>('button[data-native-chat-context-usage]')?.click()
    await settle(50)
    const rows = document.querySelectorAll<HTMLButtonElement>(
      '[data-slot="popover-content"] button[aria-controls]'
    )
    for (const index of expand) {
      rows[index]?.click()
    }
    await settle()
  }

function cardFixture(usage: Usage | 'pending', height: string, ...expand: number[]) {
  return defineFixture({
    width: 380,
    render: () => (
      <div className={`flex ${height} items-end justify-end bg-background p-4`}>
        <NativeChatContextUsageRing usage={usage === 'pending' ? usage : summarize(usage)} />
      </div>
    ),
    interact: openCard('en', ...expand)
  })
}

const antigravityCategories: AgentSessionContextUsageCategory[] = [
  {
    id: 'messages',
    name: 'Chat Messages',
    tokens: 201_300,
    children: [
      { id: 'other_steps', name: 'Other steps', tokens: 118_200 },
      { id: 'assistant_messages', name: 'Assistant replies', tokens: 61_900 },
      { id: 'user_messages', name: 'User messages', tokens: 21_200 }
    ]
  },
  { id: 'system_prompt', name: 'System Prompt', tokens: 3_400 },
  {
    id: 'system_tools',
    name: 'Tools',
    tokens: 13_500,
    children: [
      { name: 'run_command', tokens: 1_900 },
      { name: 'browser_subagent', tokens: 1_700 },
      { name: 'replace_file_content_with_a_really_long_tool_name', tokens: 1_600 },
      { name: 'grep_search', tokens: 1_100 },
      { name: 'view_file', tokens: 1_000 }
    ],
    childrenRest: { count: 17, tokens: 6_200 }
  },
  { id: 'skills', name: 'Skills', tokens: 10_900 },
  { id: 'user_rules', name: 'Rules', tokens: 9_200 },
  { id: 'subagents', name: 'Subagents', tokens: 2_300 },
  { id: 'plugins', name: 'Plugins', tokens: 1_800 },
  { id: 'other', name: 'Unspecified', tokens: 4_100 },
  {
    id: 'mcp_tools',
    name: 'Mcp Tools',
    tokens: 14_300,
    children: [
      { name: 'github', tokens: 9_800 },
      { name: 'linear', tokens: 4_500 }
    ]
  }
]

const antigravity: Usage = {
  breakdownEstimated: true,
  categories: antigravityCategories,
  ...measured(255_100, 5_700)
}

export const antigravityFull = cardFixture(antigravity, 'h-[640px]', 1)

export const claudeReport = cardFixture(
  {
    usedTokens: 607_700,
    windowTokens: 1_000_000,
    percentage: 60.8,
    categories: [
      { name: 'System prompt', tokens: 4_100 },
      { name: 'System tools', tokens: 8_900 },
      { name: 'MCP tools (deferred)', tokens: 542_000, deferred: true },
      { name: 'System tools (deferred)', tokens: 17_000, deferred: true },
      { name: 'Memory files', tokens: 5_700 },
      { name: 'Messages', tokens: 589_000 },
      { name: 'Free space', tokens: 359_300 },
      { name: 'Autocompact buffer', tokens: 33_000 }
    ],
    ...measured(598_400, 9_300)
  },
  'h-[480px]'
)

export const codexTotals = cardFixture(
  { usedTokens: 84_200, windowTokens: 272_000, percentage: 31, ...measured(0, 81_900) },
  'h-72'
)

export const percentOnly = cardFixture(
  { usedTokens: null, windowTokens: null, percentage: 37 },
  'h-40'
)

export const noCacheSplit = cardFixture(
  {
    usedTokens: 42_000,
    windowTokens: 200_000,
    percentage: 21,
    estimated: true,
    lastRequest: { kind: 'unknown', capturedAt: 0 }
  },
  'h-56'
)

export const critical = cardFixture(
  { usedTokens: 186_400, windowTokens: 200_000, percentage: 93.2, ...measured(180_000, 6_400) },
  'h-72'
)

export const pending = cardFixture('pending', 'h-36')

export const overLimit = cardFixture(
  {
    usedTokens: 206_000,
    windowTokens: 200_000,
    percentage: 103,
    categories: [
      { id: 'messages', name: 'Messages', tokens: 190_000 },
      { id: 'system_tools', name: 'System tools', tokens: 16_000 }
    ]
  },
  'h-56'
)

function PillToolbar({ width, children }: { width: number; children: React.ReactNode }) {
  return (
    <div style={{ width }}>
      <NativeChatComposerToolbar
        left={[
          {
            id: 'mode',
            priority: 5,
            content: (
              <Button variant="ghost" size="xs">
                Full access
              </Button>
            )
          }
        ]}
        right={[{ id: 'context', content: children }]}
        primary={<Button size="xs">Send</Button>}
      />
    </div>
  )
}

/** Wide, then narrow: each state must take the same width as the placeholder below it. */
export const narrowPill = defineFixture({
  width: 380,
  render: () => (
    <div className="flex flex-col gap-3 bg-background p-4">
      {[340, 170].map((width) => (
        <div key={width} className="flex flex-col gap-1">
          {[0.4, 50.9, 99.9, 103].map((percentage) => (
            <PillToolbar key={percentage} width={width}>
              <NativeChatContextUsageRing usage={summarize({ percentage })} />
            </PillToolbar>
          ))}
          <PillToolbar width={width}>
            <NativeChatContextUsageRing usage="pending" />
          </PillToolbar>
          <PillToolbar width={width}>
            <NativeChatContextUsagePlaceholder />
          </PillToolbar>
        </div>
      ))}
    </div>
  )
})

export const localizedZh = defineFixture({
  ...cardFixture(antigravity, 'h-[760px]'),
  interact: openCard('zh', 0, 1)
})
