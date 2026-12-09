import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EMPTY_STRUCTURED_AGENT_SESSION } from '../../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { StructuredAgentSessionMutationCallResult } from './mobile-structured-agent-session-rpc'
import type { AgentJournalSkillRef } from '../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import {
  readMobileNativeChatDraftText,
  readMobileNativeChatPickedSkills
} from '../composer/drafts/mobile-native-chat-draft-store'
import { useMobileStructuredAgentRewind } from './use-mobile-structured-agent-rewind'

type Reply = StructuredAgentSessionMutationCallResult<unknown>
// Keyed by the host's client and the session, as each rewind reaches the host it was sent to.
const replies = new Map<string, PromiseWithResolvers<Reply>>()
const shownToPerson: string[] = []
vi.mock('./mobile-structured-agent-session-rpc', () => ({
  requestStructuredAgentSessionMutation: (args: { client: string; sessionId: string }) => {
    const reply = Promise.withResolvers<Reply>()
    replies.set(`${args.client}:${args.sessionId}`, reply)
    return reply.promise
  }
}))
vi.mock('../history/mobile-native-chat-rewind-copy', () => ({
  sayMobileNativeChatRewind: (notice: string) => notice
}))
vi.mock('../composer/delivery/mobile-native-chat-message-hand-back', async (importActual) => {
  const actual =
    await importActual<typeof import('../composer/delivery/mobile-native-chat-message-hand-back')>()
  return {
    returnMobileNativeChatMessageToComposer: (
      ...args: Parameters<typeof actual.returnMobileNativeChatMessageToComposer>
    ) => {
      shownToPerson.push(`draft:${args[0]}`)
      actual.returnMobileNativeChatMessageToComposer(...args)
    }
  }
})

const state = {
  ...EMPTY_STRUCTURED_AGENT_SESSION,
  epoch: 'e1',
  fence: 1,
  status: 'ready' as const,
  items: [
    {
      itemId: 'user-1',
      revision: 1,
      sequence: 1,
      observedAt: 1,
      body: { kind: 'message' as const, role: 'user' as const, blocks: [] }
    }
  ]
}
type Chat = {
  sourceIdentity: string
  sessionId: string
  message?: { text: string; skills?: AgentJournalSkillRef[] }
}
type Rewind = ReturnType<typeof useMobileStructuredAgentRewind<[]>>
let shown: Rewind | undefined

function PhoneChat(chat: Chat): null {
  const { message, ...ids } = chat
  const chatState = message
    ? {
        ...state,
        items: [
          {
            ...state.items[0]!,
            body: {
              kind: 'message' as const,
              role: 'user' as const,
              blocks: [{ type: 'text' as const, text: message.text }],
              ...(message.skills ? { skills: message.skills } : {})
            }
          }
        ]
      }
    : state
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rewind reads only these fields of each.
  const args = {
    ...ids,
    client: chat.sourceIdentity,
    composerScopeKey: `${chat.sourceIdentity}:${chat.sessionId}`,
    enabled: true,
    connected: true,
    hostSupport: { phoneRewind: true },
    agent: null,
    onSendError: (text: string) => shownToPerson.push(`notice:${text}`),
    state: chatState,
    stateRef: { current: chatState },
    options: { rewindSupport: { support: { supported: true } }, rewindBlockedReason: undefined },
    turnId: null,
    backgroundTasks: { view: { isMonitoring: false } },
    sendsOut: { sending: () => false },
    commandPendingRef: { current: false },
    queuedMessages: null,
    send: () => Promise.resolve('accepted' as const)
  } as unknown as Parameters<typeof useMobileStructuredAgentRewind<[]>>[0]
  shown = useMobileStructuredAgentRewind(args)
  return null
}

let view: ReactTestRenderer | undefined
async function show(chat: Chat): Promise<Rewind> {
  await act(async () => {
    if (view) {
      view.update(createElement(PhoneChat, chat))
    } else {
      view = create(createElement(PhoneChat, chat))
    }
  })
  return shown!
}
async function rewind(confirm = () => Promise.resolve(true)): Promise<void> {
  await act(async () => {
    void shown!.rewind!.request('user-1', confirm)
    for (let tick = 0; tick < 5; tick++) {
      await Promise.resolve()
    }
  })
}

afterEach(async () => {
  // Settled before unmount, so no rewind is left waiting out its reply deadline.
  await act(async () => {
    replies.forEach((reply) => reply.resolve({ status: 'unknown' }))
  })
  act(() => view?.unmount())
  view = undefined
  replies.clear()
  shownToPerson.length = 0
})

it('keeps each chat and host its own rewind hold in one phone view', async () => {
  const hostA = { sourceIdentity: 'host-1', sessionId: 'session-a' }
  const hostB = { sourceIdentity: 'host-1', sessionId: 'session-b' }
  const otherHostA = { sourceIdentity: 'host-2', sessionId: 'session-a' }
  await show(hostA)
  await rewind()
  expect(await shown!.sendWithOutcome()).toBe('rejected')

  expect(await (await show(otherHostA)).sendWithOutcome()).toBe('accepted')
  expect(await (await show(hostB)).sendWithOutcome()).toBe('accepted')
  await rewind()
  expect(await (await show(hostA)).sendWithOutcome()).toBe('rejected')

  await act(async () => {
    replies.get('host-1:session-a')!.resolve({ status: 'unknown' })
  })
  expect(await (await show(hostA)).sendWithOutcome()).toBe('accepted')
  expect(await (await show(hostB)).sendWithOutcome()).toBe('rejected')
})

it('drops a rewind confirmed after the view moved to the same session on another host', async () => {
  const answer = Promise.withResolvers<boolean>()
  await show({ sourceIdentity: 'host-1', sessionId: 'session-s' })
  await rewind(() => answer.promise)
  await show({ sourceIdentity: 'host-2', sessionId: 'session-s' })
  await act(async () => {
    answer.resolve(true)
  })
  expect([...replies.keys()]).toEqual([])
  expect(shownToPerson).toEqual([])
  expect(await shown!.sendWithOutcome()).toBe('accepted')
})

describe('the rewound message returning to the composer', () => {
  const lint = { name: 'lint', path: '/skills/lint/SKILL.md' }
  const review = { name: 'review', path: '/skills/review/SKILL.md' }

  it.each<{ name: string; text: string; skills?: AgentJournalSkillRef[] }>([
    { name: 'one picked skill', text: 'please run $lint on src', skills: [lint] },
    { name: 'two picked skills', text: 'use $lint then $review', skills: [lint, review] },
    { name: 'no skills field', text: 'plain words with $lint typed by hand' },
    { name: 'an empty skills list', text: 'plain words with $lint typed by hand', skills: [] }
  ])('keeps the skills of a message with $name for the next send', async ({ text, skills }) => {
    const chat = {
      sourceIdentity: 'host-1',
      sessionId: `session-${text}`,
      message: { text, skills }
    }
    await show(chat)
    await rewind()
    await act(async () => {
      replies
        .get(`host-1:${chat.sessionId}`)!
        .resolve({ status: 'accepted', value: { itemId: 'user-1', epoch: 'e2', sequence: 5 } })
    })
    const scope = `host-1:${chat.sessionId}`
    expect(readMobileNativeChatDraftText(scope)).toBe(text)
    expect(readMobileNativeChatPickedSkills(scope)).toEqual(skills ?? [])
  })
})
