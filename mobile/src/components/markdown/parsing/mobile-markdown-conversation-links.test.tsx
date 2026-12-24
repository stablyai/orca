import { describe, expect, it } from 'vitest'
import { parseNativeChatConversationLink } from '../../../../../src/shared/native-chat/links/native-chat-conversation-link'
import { routeMarkdownHref } from '../links/markdown-href-routing'

describe('mobile conversation:// markdown links', () => {
  it('recognizes conversation://<id> URIs as inert (routing to none)', () => {
    const url = 'conversation://ce00f905-874b-4e33-85e8-358bdd2f1e03'
    expect(parseNativeChatConversationLink(url)).toBe('ce00f905-874b-4e33-85e8-358bdd2f1e03')
    expect(routeMarkdownHref(url)).toEqual({ kind: 'none' })
  })
})
