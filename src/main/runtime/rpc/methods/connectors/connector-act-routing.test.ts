import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { postConnectorAction } = vi.hoisted(() => ({ postConnectorAction: vi.fn() }))
let sessionBot: { id: string; name: string } | null = { id: 'bot-1', name: 'Scout' }
let tidyUp = false
let lookAround = false
let wakingTarget: {
  key: { source: string; externalId: string }
  place?: string
  turnId?: number
} | null = null

vi.mock('../../../../bots/chats/bot-session-tabs', () => ({
  botOfSession: () => sessionBot
}))
vi.mock('../../../../bots/turns/bot-turn-for', () => ({
  botTurnFor: async () => 'owner',
  sameSession: (a: string, b: string) => a === b
}))
vi.mock('../../../../connector-cloud/connector-actions', () => ({ postConnectorAction }))

import { CONNECTOR_ACT_METHOD } from './connector-act'

function makeContext(options?: { features?: string[] | null; cloudStatus?: string }) {
  const cloud =
    options?.features === null
      ? null
      : {
          cloudFeatures: () => new Set(options?.features ?? ['actions']),
          status: () => options?.cloudStatus ?? 'ready',
          isIdle: () => false
        }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: connector.act reads only these runtime members.
  return {
    runtime: {
      parts: {
        bots: {
          lookAround: {
            botOfTidyUp: () => (tidyUp ? 'bot-1' : null),
            botOfLook: () => (lookAround ? 'bot-1' : null)
          },
          getConnectorCloud: () => cloud,
          getExternalConversationSeam: () => ({ replyTarget: () => wakingTarget }),
          records: { enabled: () => true }
        },
        orchestration: {
          getOrchestrationDb: () => ({ botRequests: { getBotRequest: () => undefined } })
        }
      }
    }
  } as unknown as Parameters<typeof CONNECTOR_ACT_METHOD.handler>[1]
}

const cleanups: (() => void)[] = []

beforeEach(() => {
  sessionBot = { id: 'bot-1', name: 'Scout' }
  tidyUp = false
  lookAround = false
  wakingTarget = null
  postConnectorAction.mockReset()
  postConnectorAction.mockResolvedValue({ ok: true, value: { ok: true, result: {} } })
})

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.()
  }
})

describe('connector.act scoped routing', () => {
  it('enforces look-around and tidy-up guards on the verified caller session even when params.sessionId spoofs another chat', async () => {
    const HOME_CHAT = '11111111-1111-4111-8111-111111111111'
    const LOOK_SESSION = '22222222-2222-4222-8222-222222222222'
    const TIDY_SESSION = '33333333-3333-4333-8333-333333333333'
    const { parts } = makeContext({ features: ['actions'] }).runtime
    const makeVerifiedContext = (callerSessionId: string) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: connector.act reads only these runtime and caller fields.
      ({
        ...makeContext({ features: ['actions'] }),
        runtime: {
          parts: {
            ...parts,
            bots: {
              ...parts.bots,
              lookAround: {
                botOfLook: (id: string) => (id === LOOK_SESSION ? 'bot-1' : null),
                botOfTidyUp: (id: string) => (id === TIDY_SESSION ? 'bot-1' : null)
              }
            }
          }
        },
        orchestrationCaller: {
          address: `orca_session_id:${callerSessionId}`,
          terminalHandle: null,
          paneKey: null,
          orcaSessionId: callerSessionId,
          sessionId: callerSessionId,
          workspaceId: 'w'
        }
      }) as unknown as Parameters<typeof CONNECTOR_ACT_METHOD.handler>[1]

    await expect(
      CONNECTOR_ACT_METHOD.handler(
        {
          sessionId: HOME_CHAT,
          verb: 'post',
          ref: 'slack:T1:C1',
          args: { text: 'bypass attempt' }
        },
        makeVerifiedContext(LOOK_SESSION)
      )
    ).rejects.toMatchObject({ code: 'look_around_reads_only' })
    expect(postConnectorAction).not.toHaveBeenCalled()

    await CONNECTOR_ACT_METHOD.handler(
      {
        sessionId: HOME_CHAT,
        verb: 'read',
        ref: 'slack:T1:C1',
        args: {}
      },
      makeVerifiedContext(LOOK_SESSION)
    )
    expect(postConnectorAction).toHaveBeenCalledTimes(1)

    await expect(
      CONNECTOR_ACT_METHOD.handler(
        {
          sessionId: HOME_CHAT,
          verb: 'read',
          ref: 'slack:T1:C1',
          args: {}
        },
        makeVerifiedContext(TIDY_SESSION)
      )
    ).rejects.toMatchObject({ code: 'look_around_reads_only' })
    expect(postConnectorAction).toHaveBeenCalledTimes(1)
  })

  it('refuses Telegram buttons that come with files, rather than losing the files', async () => {
    wakingTarget = {
      key: { source: 'telegram', externalId: 'telegram:10:-100:topic:23' },
      turnId: 1
    }
    const args = { text: 'Ship it?', choices: ['Yes'], postId: 'p1', files: ['f1'] }
    await expect(
      CONNECTOR_ACT_METHOD.handler({ sessionId: 's1', verb: 'reply', args }, makeContext())
    ).rejects.toMatchObject({ code: 'local_connector_text_only' })
  })
})
