import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { AgentSessionContextReportResult } from '../../../../../shared/agent-session/conversation-context/agent-session-context-details'
import { NativeChatContextReportView } from './NativeChatContextReportView'

const result: AgentSessionContextReportResult = {
  status: 'ok',
  details: {
    model: 'claude-opus-5-5',
    usedTokens: 52_400,
    windowTokens: 200_000,
    percentage: 26,
    autoCompactAtTokens: 167_000,
    capturedAt: 0,
    categories: [
      { name: 'System prompt', tokens: 3_000 },
      { name: 'System tools', tokens: 11_800 },
      {
        name: 'Memory files',
        tokens: 2_600,
        items: [
          { name: '/home/ada/notes-app/CLAUDE.md', tokens: 1_900, source: 'Project' },
          { name: '/home/ada/.claude/CLAUDE.md', tokens: 700, source: 'User' }
        ]
      },
      {
        name: 'Skills',
        tokens: 4_000,
        items: [
          { name: 'release-notes', tokens: 2_300, source: 'projectSettings' },
          { name: 'design:critique', tokens: 1_200, source: 'design-system-review-toolkit' },
          { name: 'pdf', tokens: 500, source: 'built-in' }
        ]
      },
      {
        name: 'Messages',
        tokens: 31_000,
        itemsEstimated: true,
        items: [
          { name: 'Read', tokens: 16_400, group: 'Tool results', groupLabel: 'toolResults' },
          { name: 'Bash', tokens: 6_100, group: 'Tool results', groupLabel: 'toolResults' },
          { name: 'Assistant messages', nameLabel: 'assistantMessages', tokens: 5_200 },
          { name: 'Edit', tokens: 2_400, group: 'Tool calls', groupLabel: 'toolCalls' },
          { name: 'User messages', nameLabel: 'userMessages', tokens: 900 }
        ]
      },
      {
        name: 'MCP tools (deferred)',
        tokens: 18_200,
        deferred: true,
        items: [
          { name: 'create_issue', tokens: 7_400, group: 'tracker' },
          { name: 'search_issues', tokens: 6_300, group: 'tracker' },
          { name: 'list_events', tokens: 4_500, group: 'calendar' }
        ]
      },
      { name: 'Autocompact buffer', tokens: 33_000 },
      { name: 'Free space', tokens: 114_600 }
    ]
  }
}

const usage = {
  ...result.details,
  estimated: false,
  categories: result.details.categories.map(({ items: _items, ...category }) => category)
}

const report = (shown: AgentSessionContextReportResult | null, width = 560) =>
  defineFixture({
    width,
    render: () => (
      <div className="bg-background">
        <NativeChatContextReportView
          result={shown}
          usage={usage}
          agentLabel="Claude"
          onRetry={() => {}}
        />
      </div>
    ),
    interact: (frame) => {
      for (const row of frame.querySelectorAll<HTMLButtonElement>(
        'button[data-slot="collapsible-trigger"]'
      )) {
        row.click()
      }
    }
  })

export const expanded = report(result)
export const narrow = report(result, 320)
export const notRunning = report({ status: 'not-running' })
export const failed = report({ status: 'failed' })
export const loading = report(null)
