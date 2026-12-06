import { describe, expect, it } from 'vitest'
import { chatWorktreeIdsByChat } from './use-chat-worktree-lines'

describe('chatWorktreeIdsByChat', () => {
  it('groups each workspace under the chat its host named, keeping the record order', () => {
    const byChat = chatWorktreeIdsByChat({
      'repo-a::/home/me/repo-a/packagist-proxy': 'chat-2',
      'repo-a::/home/me/repo-a/main': 'chat-1',
      'repo-b::/home/me/repo-b/agent-9': 'chat-2'
    })
    expect(byChat.get('chat-1')).toEqual(['repo-a::/home/me/repo-a/main'])
    expect(byChat.get('chat-2')).toEqual([
      'repo-a::/home/me/repo-a/packagist-proxy',
      'repo-b::/home/me/repo-b/agent-9'
    ])
  })

  it('leaves chats with no workspace out, and an empty record out entirely', () => {
    const byChat = chatWorktreeIdsByChat({ 'repo::/r/w': 'chat-1' })
    expect(byChat.has('chat-9')).toBe(false)
    expect(chatWorktreeIdsByChat({}).size).toBe(0)
  })
})
