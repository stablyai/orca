import { beforeEach, describe, expect, it, vi } from 'vitest'

const support = vi.hoisted(() => ({
  promptCancel: (): Promise<boolean> => Promise.resolve(false)
}))
vi.mock('@/runtime/native-chat/host-capabilities/structured-agent-session-host-support', () => ({
  supportsStructuredAgentSessionPromptCancel: () => support.promptCancel(),
  supportsStructuredAgentSessionQuestionAnswers: async () => true
}))

import { cancelStructuredAgentSessionPrompt } from './structured-agent-session-prompt-response'
import type { StructuredAgentSessionAction } from '../session/structured/writes/use-structured-agent-session-mutate'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY } from '../../../../../shared/agent-session/requests/agent-session-current-requests-capability'

function action() {
  const mutate = vi.fn(async () => ({ cancelled: true }))
  const value = {
    target: { kind: 'local' },
    write: vi.fn(),
    mutate
  } as unknown as StructuredAgentSessionAction
  return { value, mutate }
}

const card: AgentJournalRenderItem = {
  itemId: 'a1',
  revision: 1,
  sequence: 2,
  observedAt: 2,
  body: {
    kind: 'approval',
    title: 'Run a command?',
    detail: null,
    options: [{ id: 'allow', label: 'Allow' }],
    resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
  }
}
const prompt = { itemId: 'a1', expectedRevision: 1 }
const marker = {
  contract: AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY,
  sessionId: 's',
  epoch: 'e',
  publisher: 'p',
  revision: 1,
  owner: 'o',
  version: 'v1'
}
/** History stands in: a marker the host has not answered, and the card still listed. */
const awaiting = { epoch: 'e', items: [card], actionablePromptIds: ['a1'], requestMarker: marker }
/** The host answered, still holding the card. */
const answered = { ...awaiting, requestAuthority: marker, currentRequests: [card] }
const read = (state: object) => () => state as typeof awaiting

describe('Cancel on a pending card', () => {
  beforeEach(() => {
    support.promptCancel = () => Promise.resolve(false)
  })

  it('names the card at its revision when the host cancels prompts', async () => {
    support.promptCancel = () => Promise.resolve(true)
    const { value, mutate } = action()
    await cancelStructuredAgentSessionPrompt(value, 'turn-1', prompt, read(awaiting))
    expect(mutate).toHaveBeenCalledWith('agentSession.cancel', 'agentSession.cancel', {
      turnId: 'turn-1',
      prompt
    })
  })

  it('after the host answered, without prompt cancel, still stops its turn, as today', async () => {
    const { value, mutate } = action()
    await cancelStructuredAgentSessionPrompt(value, 'turn-1', prompt, read(answered))
    expect(mutate).toHaveBeenCalledWith('agentSession.cancel', 'agentSession.cancel', {
      turnId: 'turn-1'
    })
  })

  it('awaiting the answer, without prompt cancel, sends nothing on every press', async () => {
    const { value, mutate } = action()
    expect(
      await cancelStructuredAgentSessionPrompt(value, 'turn-1', prompt, read(awaiting))
    ).toBeNull()
    expect(
      await cancelStructuredAgentSessionPrompt(value, 'turn-1', prompt, read(awaiting))
    ).toBeNull()
    expect(mutate).not.toHaveBeenCalled()
  })

  it('awaiting the answer, a probe that fails sends nothing, on every press', async () => {
    support.promptCancel = () => Promise.reject(new Error('probe unavailable'))
    const { value, mutate } = action()
    expect(
      await cancelStructuredAgentSessionPrompt(value, 'turn-1', prompt, read(awaiting))
    ).toBeNull()
    expect(
      await cancelStructuredAgentSessionPrompt(value, 'turn-1', prompt, read(awaiting))
    ).toBeNull()
    expect(mutate).not.toHaveBeenCalled()
  })

  it('a probe that resolves after the card left sends nothing', async () => {
    let state: object = awaiting
    support.promptCancel = async () => {
      // While the probe was out the stream resolved the card.
      state = { ...awaiting, items: [] }
      return true
    }
    const { value, mutate } = action()
    expect(
      await cancelStructuredAgentSessionPrompt(
        value,
        'turn-1',
        prompt,
        () => state as typeof awaiting
      )
    ).toBeNull()
    expect(mutate).not.toHaveBeenCalled()
  })

  it('a probe that resolves after a new revision of the card sends nothing for the old one', async () => {
    let state: object = awaiting
    support.promptCancel = async () => {
      state = { ...awaiting, items: [{ ...card, revision: 2 }] }
      return true
    }
    const { value, mutate } = action()
    expect(
      await cancelStructuredAgentSessionPrompt(
        value,
        'turn-1',
        prompt,
        () => state as typeof awaiting
      )
    ).toBeNull()
    expect(mutate).not.toHaveBeenCalled()
  })

  it('a probe that resolves after switching to another chat with the same card id sends nothing', async () => {
    let state: object = awaiting
    support.promptCancel = async () => {
      // Navigated: the reader now shows another session whose card has the same id and revision.
      state = {
        ...awaiting,
        epoch: 'e-other',
        requestMarker: { ...marker, sessionId: 'other', epoch: 'e-other', version: 'w1' }
      }
      return true
    }
    const { value, mutate } = action()
    expect(
      await cancelStructuredAgentSessionPrompt(
        value,
        'turn-1',
        prompt,
        () => state as typeof awaiting
      )
    ).toBeNull()
    expect(mutate).not.toHaveBeenCalled()
  })

  it('a probe that fails after the reader started awaiting a marker sends nothing', async () => {
    let state: object = answered
    support.promptCancel = async () => {
      state = { ...awaiting, requestMarker: { ...marker, version: 'v2', revision: 2 } }
      throw new Error('probe unavailable')
    }
    const { value, mutate } = action()
    expect(
      await cancelStructuredAgentSessionPrompt(
        value,
        'turn-1',
        prompt,
        () => state as typeof awaiting
      )
    ).toBeNull()
    expect(mutate).not.toHaveBeenCalled()
  })

  it('pressed while awaiting, still guarded if the answer lands during the probe', async () => {
    let state: object = awaiting
    support.promptCancel = async () => {
      state = answered
      return false
    }
    const { value, mutate } = action()
    expect(
      await cancelStructuredAgentSessionPrompt(
        value,
        'turn-1',
        prompt,
        () => state as typeof awaiting
      )
    ).toBeNull()
    expect(mutate).not.toHaveBeenCalled()
  })
})

describe("Cancel while awaiting compares each part of the pressed card's identity", () => {
  const pressed = { ...awaiting, host: 'local', fence: 1, presented: true }
  const changes: [string, object][] = [
    ['host', { host: 'environment:other' }],
    ['journal epoch', { epoch: 'e2' }],
    ['fence', { fence: 2 }],
    ['marker session', { requestMarker: { ...marker, sessionId: 's2' } }],
    ['marker epoch', { requestMarker: { ...marker, epoch: 'e2' } }],
    ['publisher', { requestMarker: { ...marker, publisher: 'p2' } }],
    ['owner', { requestMarker: { ...marker, owner: 'o2' } }],
    ['marker version', { requestMarker: { ...marker, version: 'v2' } }],
    ['authority', { requestAuthority: { ...marker, version: 'v9' } }],
    ['pane visit', { presented: false }]
  ]

  it('sends the prompt cancel when nothing changed during the probe', async () => {
    support.promptCancel = () => Promise.resolve(true)
    const { value, mutate } = action()
    await cancelStructuredAgentSessionPrompt(
      value,
      'turn-1',
      prompt,
      () => pressed as typeof awaiting
    )
    expect(mutate).toHaveBeenCalledWith('agentSession.cancel', 'agentSession.cancel', {
      turnId: 'turn-1',
      prompt: { itemId: 'a1', expectedRevision: 1 }
    })
  })

  it.each(changes)(
    'sends nothing when only the %s changed during the probe',
    async (_name, change) => {
      let state: object = pressed
      support.promptCancel = async () => {
        state = { ...pressed, ...change }
        return true
      }
      const { value, mutate } = action()
      expect(
        await cancelStructuredAgentSessionPrompt(
          value,
          'turn-1',
          prompt,
          () => state as typeof awaiting
        )
      ).toBeNull()
      expect(mutate).not.toHaveBeenCalled()
    }
  )
})
