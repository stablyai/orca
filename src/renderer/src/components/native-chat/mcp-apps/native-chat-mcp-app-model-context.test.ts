import { describe, expect, it } from 'vitest'
import {
  dropNativeChatMcpAppModelContext,
  keepNativeChatMcpAppModelContext,
  takeNativeChatMcpAppModelContext
} from './native-chat-mcp-app-model-context'

const APP = { server: 'fixture', tool: 'show_counter', resourceUri: 'ui://fixture/counter.html' }

describe('MCP App view context for the model', () => {
  it('rides on the next message of its chat only, once, quoted and named', () => {
    keepNativeChatMcpAppModelContext('chat-a', 'call-1', APP, { text: 'first' })
    keepNativeChatMcpAppModelContext('chat-a', 'call-1', APP, { text: 'The count is 4.\nMore.' })
    expect(takeNativeChatMcpAppModelContext('chat-b', 'hello').text).toBe('hello')
    expect(takeNativeChatMcpAppModelContext('chat-a', 'hello').text).toBe(
      'hello\n\nContext from the "show_counter" view of the MCP server "fixture":\n> The count is 4.\n> More.'
    )
    expect(takeNativeChatMcpAppModelContext('chat-a', 'again').text).toBe('again')
    expect(takeNativeChatMcpAppModelContext(undefined, 'no chat').text).toBe('no chat')
  })

  it('goes back to its view when the send is refused, unless the view saved a newer one', () => {
    keepNativeChatMcpAppModelContext('chat-c', 'call-1', APP, { text: 'old one' })
    keepNativeChatMcpAppModelContext('chat-c', 'call-2', APP, { text: 'other view' })
    const taken = takeNativeChatMcpAppModelContext('chat-c', 'hello')
    keepNativeChatMcpAppModelContext('chat-c', 'call-1', APP, { text: 'new one' })
    taken.handBack()
    const sent = takeNativeChatMcpAppModelContext('chat-c', '').text
    expect(sent).toContain('> new one')
    expect(sent).toContain('> other view')
    expect(sent).not.toContain('old one')
  })

  it('is dropped by the person, and by a view that saves nothing', () => {
    keepNativeChatMcpAppModelContext('chat-d', 'call-1', APP, { text: 'kept' })
    keepNativeChatMcpAppModelContext('chat-d', 'call-2', APP, { text: 'kept too' })
    dropNativeChatMcpAppModelContext('chat-d', 'call-1')
    keepNativeChatMcpAppModelContext('chat-d', 'call-2', APP, { text: '  ' })
    expect(takeNativeChatMcpAppModelContext('chat-d', 'hello').text).toBe('hello')
  })
})
