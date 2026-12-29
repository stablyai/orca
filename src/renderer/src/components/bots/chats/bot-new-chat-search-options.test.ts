import { describe, expect, it } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { findMatchingTabAgentLaunchOptions } from '../../tab-bar/create-entry/tab-agent-launch-options'
import { buildBotNewChatSearchOptions } from './bot-new-chat-search-options'

const bot: Bot = {
  id: 'release-helper',
  name: 'Release helper',
  hostId: 'local',
  folder: 'release-helper',
  folderWorkspaceId: 'fw-release-helper',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'release-helper-chat',
  createdAt: 0,
  updatedAt: 0
}

const agents = [
  { agent: 'claude' },
  { agent: 'codex' },
  { agent: 'cursor', unavailable: 'not-on-host' },
  { agent: 'grok' }
] as const

const withoutHome = buildBotNewChatSearchOptions(bot, agents)
const withHome = buildBotNewChatSearchOptions(bot, agents, {}, undefined, true)

const search = (query: string, options = withoutHome): string[] =>
  findMatchingTabAgentLaunchOptions(query, options).map((option) => option.label)

describe('buildBotNewChatSearchOptions', () => {
  it('leaves Home Chat out unless the opt-in entry is on', () => {
    expect(search('home')).toEqual([])
    expect(search('chat')).not.toContain('New Home Chat')
    expect(withHome.some((option) => option.botChat?.home)).toBe(true)
    expect(withoutHome.some((option) => option.botChat?.home)).toBe(false)
  })

  it('finds only the side chat on the agent typed', () => {
    expect(search('codex')).toEqual(['Codex'])
    expect(search('Codex')).toEqual(['Codex'])
    // A shared prefix lists every chat it starts a word of, in the list's order.
    expect(search('cod')).toEqual(['Claude Code', 'Codex'])
    expect(search('grok')).toEqual(['Grok'])
  })

  it('finds the side chat by any of the agent’s names', () => {
    expect(search('claude')).toEqual(['Claude Code'])
    expect(search('claude code')).toEqual(['Claude Code'])
  })

  it('never matches the Home Chat on the bot’s own agent', () => {
    expect(search('claude', withHome)).not.toContain('New Home Chat')
  })

  it('finds the Home Chat by its own name when the entry is on', () => {
    expect(search('home', withHome)).toEqual(['New Home Chat'])
    expect(search('new home chat', withHome)).toEqual(['New Home Chat'])
  })

  it('lists every chat for a word they share, an unavailable one last', () => {
    expect(search('chat', withHome)).toEqual([
      'New Home Chat',
      'Claude Code',
      'Codex',
      'Grok',
      'Cursor'
    ])
  })

  it('launches through the bot and says why a chat cannot start', () => {
    const home = withHome[0]
    const claude = withHome[1]
    const cursor = withHome.find((option) => option.botChat?.agent === 'cursor')
    expect(home?.botChat).toEqual({ bot, agent: 'claude', home: true })
    expect(claude?.botChat).toEqual({ bot, agent: 'claude' })
    expect(cursor).toMatchObject({ disabled: true, botChat: { agent: 'cursor' } })
    expect(cursor?.reason).toBeTruthy()
  })
})
