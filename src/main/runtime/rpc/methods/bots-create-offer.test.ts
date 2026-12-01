import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RpcContext } from '../core'
import { BOT_CREATE_OFFER_METHOD } from './bots-create-offer'

const { host, appended } = vi.hoisted(() => {
  const appended: { body: Record<string, unknown>; messageId: string }[] = []
  const host = {
    deps: {
      store: {
        getConversation: () => ({ location: { workspaceId: 'folder:home-1' } })
      }
    },
    captureAgentStartDestination: async () => ({ sessionId: 'chat-1' }),
    appendAgentStart: async (
      _destination: unknown,
      entry: { body: Record<string, unknown>; messageId: string }
    ) => {
      appended.push(entry)
    }
  }
  return { host, appended }
})

vi.mock('../../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => host
}))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only these runtime fields.
const runtime = {
  bots: {
    assertEnabled: () => {},
    list: () => [{ id: 'b1', name: 'Atlas', folderWorkspaceId: 'home-1' }]
  },
  lookAround: {
    botOfLook: () => null
  }
} as unknown as RpcContext['runtime']

afterEach(() => {
  appended.length = 0
})

describe('bots.createOffer', () => {
  it('posts a create-offer card without promising a Dismiss or Not now reply', async () => {
    const result = await BOT_CREATE_OFFER_METHOD.handler(
      {
        callerSessionId: 'chat-1',
        name: 'Cutter',
        purpose: 'Tracks release blockers.'
      },
      { caller: { kind: 'desktop' }, runtime }
    )

    expect(result.offered).toBe(true)
    expect(result.message).toBe(
      'Your owner now sees a card proposing Cutter. Nothing is created until they press Create bot; if they create it, it starts with this purpose in its SOUL.md.'
    )
    expect(appended).toHaveLength(1)
    expect(appended[0]?.messageId).toMatch(/^bot-create-offer:/)
    expect(appended[0]?.body).toMatchObject({
      presentation: 'bot-create-offer',
      botCreateOffer: {
        botId: 'b1',
        proposal: { name: 'Cutter', purpose: 'Tracks release blockers.' }
      }
    })
  })
})
