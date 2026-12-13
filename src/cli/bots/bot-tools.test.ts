import { describe, expect, it } from 'vitest'
import type { BotTools } from '../../shared/bot-tools'
import { formatBotTools } from './bot-tools'

const HINT =
  "Your MCP servers: off. Host MCP servers reach this bot only when it's on (Bot settings › Tools)."

const tools = (hostMcpServers?: boolean): BotTools => ({
  agent: 'codex',
  own: [],
  inherited: [{ name: 'github' }],
  ...(hostMcpServers === undefined ? {} : { hostMcpServers })
})

describe('formatBotTools', () => {
  it('says why host MCP servers are missing when the bot is opted out', () => {
    expect(formatBotTools(tools(false))).toBe(
      ['No tools of its own yet.', '1 more from your Codex: github', HINT].join('\n')
    )
  })

  it('adds nothing when the bot is opted in or the host predates the switch', () => {
    expect(formatBotTools(tools(true))).toBe(
      'No tools of its own yet.\n1 more from your Codex: github'
    )
    expect(formatBotTools(tools(undefined))).not.toContain('Your MCP servers')
  })
})
