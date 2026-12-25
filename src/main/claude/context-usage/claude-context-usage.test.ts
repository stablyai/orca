import { expect, it } from 'vitest'
import { claudeContextReportFromControl } from './claude-context-usage'

const base = { model: 'm', totalTokens: 100, maxTokens: 900, rawMaxTokens: 1000 }

it('maps only supplied summary children, aggregating loaded MCP tools and keeping plugin costs inside skills', () => {
  const report = claudeContextReportFromControl(
    {
      ...base,
      categories: [
        { id: 'memory_files', name: 'File context', tokens: 10 },
        { id: 'mcp_tools', name: 'MCP tools', tokens: 10 },
        { id: 'mcp_instructions', name: 'MCP instructions', tokens: 10 },
        { id: 'custom_agents', name: 'Agents', tokens: 10 },
        { id: 'skills', name: 'Skills', tokens: 10 },
        { id: 'plugins', name: 'Plugins', tokens: 10 },
        { id: 'system_tools', name: 'System tools', tokens: 10 },
        { id: 'system_prompt', name: 'System prompt', tokens: 10 },
        { id: 'messages', name: 'Messages', tokens: 30, kind: 'used' }
      ],
      memoryFiles: [
        { path: '/hidden/a/file.md', tokens: 4 },
        { path: 'C:\\hidden\\b\\file.md', tokens: 6 }
      ],
      mcpTools: [
        { serverName: 'a', tokens: 3 },
        { serverName: 'b', tokens: 4 },
        { serverName: 'a', tokens: 3, isLoaded: true },
        { serverName: 'a', tokens: 500, isLoaded: false }
      ],
      mcpInstructions: [{ serverName: 'a', tokens: 10 }],
      skills: { skillFrontmatter: [{ name: 'reader', pluginName: 'docs', tokens: 10 }] },
      agents: [{ agentType: 'helper', tokens: 10 }],
      systemTools: Array.from({ length: 10 }, (_, i) => ({ name: `Tool ${i}`, tokens: 1 })),
      systemPromptSections: [{ name: 'Intro', tokens: 10 }],
      messageBreakdown: {
        toolCallTokens: 8,
        toolResultTokens: 7,
        attachmentTokens: 6,
        assistantMessageTokens: 5,
        userMessageTokens: 3,
        redirectedContextTokens: 0,
        unattributedTokens: 1
      }
    },
    1
  )
  expect(report?.windowTokens).toBe(1000)
  const rows = report?.categories ?? []
  expect(rows.map((row) => row.id)).toEqual([
    'memory_files',
    'mcp_tools',
    'mcp_instructions',
    'custom_agents',
    'skills',
    'system_tools',
    'system_prompt',
    'messages'
  ])
  expect(rows[0].children).toEqual([
    { name: 'b/file.md', tokens: 6 },
    { name: 'a/file.md', tokens: 4 }
  ])
  expect(rows[1].children).toEqual([
    { name: 'a', tokens: 6 },
    { name: 'b', tokens: 4 }
  ])
  expect(rows[2].children).toEqual([{ name: 'a', tokens: 10 }])
  expect(rows[3].children).toEqual([{ name: 'helper', tokens: 10 }])
  expect(rows[4].children).toEqual([{ name: 'reader (docs)', tokens: 10 }])
  expect(rows[5].children).toHaveLength(8)
  expect(rows[5].childrenRest).toEqual({ count: 2, tokens: 2 })
  expect(rows[6].children).toEqual([{ name: 'Intro', tokens: 10 }])
  expect(rows[7].children?.map((c) => [c.id, c.tokens])).toEqual([
    ['tool_calls', 8],
    ['tool_results', 7],
    ['attachments', 6],
    ['assistant_messages', 5],
    ['user_messages', 3],
    ['other_steps', 1]
  ])
})

it('classifies new CLI rows by kind and accepts old or partial summaries without inventing children', () => {
  const report = claudeContextReportFromControl(
    {
      ...base,
      apiUsage: { input_tokens: 10 },
      categories: [
        { kind: 'free', name: 'Remaining', tokens: 850 },
        { kind: 'buffer', name: 'Reserve', tokens: 50 },
        { kind: 'deferred', name: 'Pending', tokens: 250 },
        { id: 'mcp_tools_deferred', name: 'MCP tools (deferred)', tokens: 70, isDeferred: true },
        { name: 'Messages', tokens: 60 },
        { id: 'future', name: 'Future', tokens: 40 }
      ]
    },
    2
  )
  expect(report?.categories).toEqual([
    { id: 'free_space', name: 'Remaining', tokens: 850 },
    { id: 'compact_buffer', name: 'Reserve', tokens: 50 },
    { deferred: true, name: 'Pending', tokens: 250 },
    { id: 'mcp_tools_deferred', deferred: true, name: 'MCP tools (deferred)', tokens: 70 },
    { id: 'messages', name: 'Messages', tokens: 60 },
    { name: 'Future', tokens: 40 }
  ])
  expect(report?.apiUsage).toEqual({ kind: 'unknown', capturedAt: 2 })
})
