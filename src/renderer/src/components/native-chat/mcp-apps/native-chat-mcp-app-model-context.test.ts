import { describe, expect, it } from 'vitest'
import {
  dropNativeChatMcpAppModelContext,
  keepNativeChatMcpAppModelContext,
  settleNativeChatMcpAppModelContextCarry,
  withNativeChatMcpAppModelContext
} from './native-chat-mcp-app-model-context'

const APP = { server: 'fixture', tool: 'show_counter', resourceUri: 'ui://fixture/counter.html' }

describe('MCP App view context for the model', () => {
  it('rides on the next message of its chat only, once, quoted and named', () => {
    keepNativeChatMcpAppModelContext('chat-a', 'call-1', APP, { text: 'first' })
    keepNativeChatMcpAppModelContext('chat-a', 'call-1', APP, { text: 'The count is 4.\nMore.' })
    expect(withNativeChatMcpAppModelContext('chat-b', 'hello')).toBe('hello')
    expect(withNativeChatMcpAppModelContext('chat-a', 'hello')).toBe(
      'hello\n\nContext from the "show_counter" view of the MCP server "fixture":\n> The count is 4.\n> More.'
    )
    settleNativeChatMcpAppModelContextCarry()?.(true)
    expect(withNativeChatMcpAppModelContext('chat-a', 'again')).toBe('again')
  })

  it('goes back to its view when the send is refused, unless the view saved a newer one', () => {
    keepNativeChatMcpAppModelContext('chat-c', 'call-1', APP, { text: 'old one' })
    keepNativeChatMcpAppModelContext('chat-c', 'call-2', APP, { text: 'other view' })
    withNativeChatMcpAppModelContext('chat-c', 'hello')
    const settle = settleNativeChatMcpAppModelContextCarry()
    keepNativeChatMcpAppModelContext('chat-c', 'call-1', APP, { text: 'new one' })
    settle?.(false)
    const sent = withNativeChatMcpAppModelContext('chat-c', '')
    expect(sent).toContain('> new one')
    expect(sent).toContain('> other view')
    expect(sent).not.toContain('old one')
    settleNativeChatMcpAppModelContextCarry()?.(true)
  })

  it('is settled only by the sender on the stack, and dropped by the person or an empty save', async () => {
    keepNativeChatMcpAppModelContext('chat-d', 'call-1', APP, { text: 'kept' })
    withNativeChatMcpAppModelContext('chat-d', 'hello')
    await Promise.resolve()
    expect(settleNativeChatMcpAppModelContextCarry()).toBeNull()

    keepNativeChatMcpAppModelContext('chat-d', 'call-1', APP, { text: 'kept' })
    keepNativeChatMcpAppModelContext('chat-d', 'call-2', APP, { text: 'kept too' })
    dropNativeChatMcpAppModelContext('chat-d', 'call-1')
    keepNativeChatMcpAppModelContext('chat-d', 'call-2', APP, { text: '  ' })
    expect(withNativeChatMcpAppModelContext('chat-d', 'hello')).toBe('hello')
  })
})
