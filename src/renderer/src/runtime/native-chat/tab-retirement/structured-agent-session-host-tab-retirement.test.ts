// A bot side chat's close is shared by repeats of the same showing, never by a showing reopened since.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const tabs = vi.hoisted((): { showing: string; closes: string[] } => ({
  showing: 'first',
  closes: []
}))

vi.mock('./bot-side-chat-tab-close', () => ({
  botSideChatTab: () => ({ bot: { id: 'bot-1' }, showing: tabs.showing }),
  closeBotSideChatTab: (_args: unknown, tab: { showing: string }) => {
    tabs.closes.push(tab.showing)
    return new Promise<boolean>(() => {})
  }
}))
vi.mock(
  '@/components/native-chat/session/structured/read/structured-agent-session-read-owner-registry',
  () => ({ retireStructuredAgentSessionReadOwner: vi.fn() })
)
vi.mock('@/lib/agent-session/options/structured-agent-session-selection-controller', () => ({
  forgetStructuredSessionSelection: vi.fn()
}))

const { retireStructuredAgentSessionTab } =
  await import('./structured-agent-session-host-tab-retirement')

const close = () =>
  void retireStructuredAgentSessionTab({
    target: { kind: 'local' },
    worktreeId: 'folder:w1',
    sessionId: 'side-1'
  })

beforeEach(() => {
  tabs.closes = []
})

describe("closing a bot side chat's tab", () => {
  it('shares one request between closes of one showing, and sends one for a showing reopened since', () => {
    tabs.showing = 'first'
    close()
    close()
    expect(tabs.closes).toEqual(['first'])

    // Reopened while the first close is still pending: its x is a new close.
    tabs.showing = 'second'
    close()
    expect(tabs.closes).toEqual(['first', 'second'])
  })
})
