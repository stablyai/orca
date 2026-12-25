import { describe, expect, it } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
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

const options = buildBotNewChatSearchOptions(bot, [
  { agent: 'claude' },
  { agent: 'codex' },
  { agent: 'cursor', unavailable: 'not-on-host' },
  { agent: 'grok' }
])

const search = (query: string): string[] =>
  findMatchingTabAgentLaunchOptions(query, options).map((option) => option.label)

describe('buildBotNewChatSearchOptions', () => {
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

  it('does not offer New Home Chat in search results', () => {
    expect(search('home')).toEqual([])
    expect(search('new home chat')).toEqual([])
  })

  it('lists every side chat for a word they share, an unavailable one last', () => {
    expect(search('chat')).toEqual(['Claude Code', 'Codex', 'Grok', 'Cursor'])
    expect(search('side')).toEqual(['Claude Code', 'Codex', 'Grok', 'Cursor'])
  })

  it('finds nothing for a word no chat has', () => {
    expect(search('readme')).toEqual([])
    // One keystroke is too little to pick an agent, as in any other workspace.
    expect(search('c')).toEqual([])
  })

  it('launches through the bot and says why a chat cannot start', () => {
    const [claude, , cursor] = options
    expect(claude?.botChat).toEqual({ bot, agent: 'claude' })
    expect(cursor).toMatchObject({ disabled: true, botChat: { agent: 'cursor' } })
    expect(cursor?.reason).toBeTruthy()
  })
})
