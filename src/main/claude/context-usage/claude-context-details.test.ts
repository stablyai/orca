import { expect, it } from 'vitest'
import { claudeContextDetailsFromControl } from './claude-context-details'

// The shape Claude Code 2.1.347 answers `get_context_usage` with.
const REPORT = {
  model: 'claude-opus-5-5',
  totalTokens: 9_000,
  rawMaxTokens: 200_000,
  percentage: 5,
  categories: [
    { id: 'mcp_tools', name: 'MCP tools', tokens: 300 },
    { id: 'mcp_tools_deferred', name: 'MCP tools (deferred)', tokens: 500, isDeferred: true },
    { id: 'custom_agents', name: 'Custom agents', tokens: 100 },
    { id: 'skills', name: 'Skills', tokens: 700 },
    { id: 'messages', name: 'Messages', tokens: 1_900 },
    { id: 'free_space', name: 'Free space', tokens: 191_000 }
  ],
  mcpTools: [
    { name: 'mcp__tracker__search', serverName: 'tracker', tokens: 300, isLoaded: true },
    { name: 'mcp__tracker__create', serverName: 'tracker', tokens: 500, isLoaded: false }
  ],
  agents: [{ agentType: 'reviewer', source: 'userSettings', tokens: 100 }],
  skills: {
    skillFrontmatter: [
      { name: 'pdf', source: 'built-in', tokens: 200 },
      { name: 'critique', source: 'plugin', pluginName: 'design', tokens: 500 }
    ]
  },
  messageBreakdown: {
    toolResultTokens: 900,
    toolCallTokens: 100,
    attachmentTokens: 40_000,
    assistantMessageTokens: 0,
    userMessageTokens: 300,
    toolCallsByType: [{ name: 'Read', callTokens: 100, resultTokens: 900 }],
    attachmentsByType: [{ name: 'hook_success', tokens: 40_000 }]
  }
}

const EXPECTED = [
  {
    id: 'mcp_tools',
    name: 'MCP tools',
    tokens: 300,
    items: [{ name: 'search', tokens: 300, group: 'tracker' }]
  },
  {
    id: 'mcp_tools_deferred',
    name: 'MCP tools (deferred)',
    tokens: 500,
    deferred: true,
    items: [{ name: 'create', tokens: 500, group: 'tracker' }]
  },
  {
    id: 'custom_agents',
    name: 'Custom agents',
    tokens: 100,
    items: [{ name: 'reviewer', tokens: 100, source: 'userSettings' }]
  },
  {
    id: 'skills',
    name: 'Skills',
    tokens: 700,
    items: [
      { name: 'critique', tokens: 500, source: 'design' },
      { name: 'pdf', tokens: 200, source: 'built-in' }
    ]
  },
  {
    id: 'messages',
    name: 'Messages',
    tokens: 1_900,
    itemsEstimated: true,
    items: [
      { name: 'Read', tokens: 900, group: 'Tool results', groupLabel: 'toolResults' },
      { name: 'User messages', nameLabel: 'userMessages', tokens: 300 },
      { name: 'Read', tokens: 100, group: 'Tool calls', groupLabel: 'toolCalls' }
    ]
  },
  { id: 'free_space', name: 'Free space', tokens: 191_000 }
]

it('lists each token once, under its own category', () => {
  expect(claudeContextDetailsFromControl(REPORT, 1)?.categories).toEqual(EXPECTED)
})

it('lists the same items for a CLI that sends no category ids', () => {
  const categories = REPORT.categories.map(({ id: _id, ...category }) => category)
  expect(claudeContextDetailsFromControl({ ...REPORT, categories }, 1)?.categories).toEqual(
    EXPECTED.map(({ id: _id, ...category }) => category)
  )
})
