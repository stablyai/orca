import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { BotsDisabledError } from '../../../../shared/bots-switch'
import { BotLookAroundStore } from '../../../bots/bot-look-around-store'
import { EMPTY_BOT_LOOK, upNextItems } from '../../../bots/bot-look-around-state'
import { readTestJournalItems } from '../../../native-chat/agent-session-journal/journal-observation.test-support'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import type { RpcContext } from '../core'
import { BOT_LOOK_AROUND_METHODS } from './bots-look-around'

const start = BOT_LOOK_AROUND_METHODS.find((method) => method.name === 'bots.suggestions.start')!
const ASK = 'Review PR #12'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the Chat reads only these fields.
const BOT = {
  id: 'bot-1',
  agent: 'codex',
  chatSessionId: HOST_TEST_SESSION,
  folderWorkspaceId: 'home'
} as Bot

describe("Start on a suggestion, through the host's real Start and the bot's real Chat", () => {
  let rig: QueuedMessageTestRig
  let enabled: boolean
  let hostUp: boolean
  let lookAround: BotLookAroundStore

  beforeEach(async () => {
    // The rig's host lives at HOST_TEST_NOW; Start's operation ids are minted from Date.now().
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(HOST_TEST_NOW)
    rig = await createQueuedMessageTestRig()
    setStructuredAgentSessionHost(rig.host)
    enabled = true
    hostUp = true
    lookAround = new BotLookAroundStore({ read: () => null, write: async () => {} }, () => {})
    const suggestion = (id: string, item?: number) => ({
      id,
      title: id,
      why: 'why',
      ask: ASK,
      createdAt: HOST_TEST_NOW,
      runSessionId: 'look-1',
      status: 'open' as const,
      ...(item ? { item } : {})
    })
    lookAround.update(BOT.id, () => ({
      state: { ...EMPTY_BOT_LOOK, suggestions: [suggestion('s-1'), suggestion('idle', 7)] },
      result: null
    }))
  })

  afterEach(async () => {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
    vi.useRealTimers()
  })

  function startAs(
    params: { suggestionId: string; send?: true },
    by: Pick<RpcContext, 'caller'> = { caller: { kind: 'desktop' } }
  ) {
    const runtime = {
      bots: {
        list: () => [BOT],
        setChatSession: async () => BOT,
        assertEnabled: () => {
          if (!enabled) {
            throw new BotsDisabledError()
          }
        }
      },
      lookAround,
      ensureStructuredAgentSessionHost: async () => {
        if (!hostUp) {
          throw new Error('structured_sessions_unavailable')
        }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Start reads only these.
    const context = { runtime, ...by } as unknown as RpcContext
    return start.handler({ botId: BOT.id, ...params }, context)
  }

  const listed = () => upNextItems(lookAround.get(BOT.id), Date.now()).map(({ id }) => id)

  async function chatTexts(): Promise<{ sent: string[]; queued: string[] }> {
    const { journal } = await rig.host.conversation(HOST_TEST_SESSION)
    const texts = (blocks: readonly { type: string; text?: string }[]) =>
      blocks.flatMap((block) => (block.type === 'text' && block.text ? [block.text] : []))
    const sent = (await readTestJournalItems(journal)).flatMap(({ body }) =>
      body.kind === 'message' && body.role === 'user' ? texts(body.blocks) : []
    )
    const queued = (await journal.queuedMessages.list())
      .filter((row) => row.state === 'waiting')
      .flatMap((row) => texts(row.body.blocks))
    return { sent, queued }
  }

  it('sends once when idle, even when Start is pressed twice at once', async () => {
    const both = await Promise.all([
      startAs({ suggestionId: 's-1', send: true }),
      startAs({ suggestionId: 's-1', send: true })
    ])

    expect(both).toEqual([
      { ask: ASK, sent: true },
      { ask: ASK, sent: true }
    ])
    expect(await chatTexts()).toEqual({ sent: [ASK], queued: [] })
    expect(listed()).toEqual(['idle'])
  })

  it('queues behind a running turn', async () => {
    await rig.workingSend()

    await expect(startAs({ suggestionId: 's-1', send: true })).resolves.toEqual({
      ask: ASK,
      sent: true
    })
    expect(await chatTexts()).toEqual({ sent: ['work on this'], queued: [ASK] })
  })

  it('keeps the suggestion listed when the Chat cannot take it, and a retry sends it once', async () => {
    hostUp = false
    await expect(startAs({ suggestionId: 's-1', send: true })).rejects.toThrow(
      'suggestion_not_sent'
    )
    expect(listed()).toContain('s-1')
    expect(await chatTexts()).toEqual({ sent: [], queued: [] })

    hostUp = true
    await expect(startAs({ suggestionId: 's-1', send: true })).resolves.toEqual({
      ask: ASK,
      sent: true
    })
    await expect(startAs({ suggestionId: 's-1', send: true })).resolves.toEqual({
      ask: ASK,
      sent: true
    })
    expect(await chatTexts()).toEqual({ sent: [ASK], queued: [] })
  })

  it('refuses before any change when bots are off, or the caller is an agent or unnamed', async () => {
    enabled = false
    await expect(startAs({ suggestionId: 's-1', send: true })).rejects.toThrow(BotsDisabledError)
    await expect(startAs({ suggestionId: 's-1' })).rejects.toThrow(BotsDisabledError)
    enabled = true
    for (const caller of [{ kind: 'local-cli' as const }, undefined]) {
      await expect(startAs({ suggestionId: 's-1', send: true }, { caller })).rejects.toThrow(
        'Start a suggestion in Orca.'
      )
    }
    expect(listed()).toEqual(['s-1', 'idle'])
    expect(await chatTexts()).toEqual({ sent: [], queued: [] })
  })

  it('hands the ask back to draft for a client that does not send, and for an idle item', async () => {
    await expect(startAs({ suggestionId: 's-1' })).resolves.toEqual({ ask: ASK })
    await expect(startAs({ suggestionId: 'idle', send: true })).resolves.toEqual({ ask: ASK })

    expect(listed()).toEqual([])
    expect(await chatTexts()).toEqual({ sent: [], queued: [] })
  })
})
