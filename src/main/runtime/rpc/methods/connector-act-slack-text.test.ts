import { beforeEach, describe, expect, it, vi } from 'vitest'

const { postConnectorAction } = vi.hoisted(() => ({ postConnectorAction: vi.fn() }))
vi.mock('../../../bots/bot-session-tabs', () => ({
  botOfSession: () => ({ id: 'bot-1', name: 'Reviewer' })
}))
vi.mock('../../../bots/bot-turn-for', () => ({ botTurnFor: async () => undefined }))
vi.mock('../../../connector-cloud/connector-actions', () => ({ postConnectorAction }))

import { CONNECTOR_ACT_METHOD } from './connector-act'

function context() {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a post reaches the cloud reading only these runtime fields.
  return {
    runtime: {
      bots: { enabled: () => true },
      lookAround: { botOfTidyUp: () => null, botOfLook: () => null },
      getConnectorCloud: () => ({
        cloudFeatures: () => new Set(['actions']),
        status: () => 'ready'
      }),
      getExternalConversationSeam: () => undefined
    }
  } as unknown as Parameters<typeof CONNECTOR_ACT_METHOD.handler>[1]
}

const link = "[draft](https://x.dev/(it's)/Users/ada/r.html)"
const text = `${link} is ready: /Users/ada/reports/r.html`
const post = (ref: string) => ({
  sessionId: 'session-1',
  verb: 'post' as const,
  ref,
  args: { text, postId: 'p-1' }
})
const sentText = (): unknown => postConnectorAction.mock.calls[0]?.[1]?.args?.text

describe('connector.act words by destination', () => {
  beforeEach(() => {
    postConnectorAction.mockReset()
    postConnectorAction.mockResolvedValue({ ok: true, value: { ok: true, result: {} } })
  })

  it('shortens a Slack post’s private path and keeps its complete remote link as written', async () => {
    await CONNECTOR_ACT_METHOD.handler(post('#general'), context())
    expect(sentText()).toBe(`${link} is ready: r.html`)
  })

  it('sends a post to a Linear issue as written', async () => {
    await CONNECTOR_ACT_METHOD.handler(post('ENG-1'), context())
    expect(sentText()).toBe(text)
  })
})
