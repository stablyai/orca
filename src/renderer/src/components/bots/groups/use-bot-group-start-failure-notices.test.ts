// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { structuredAgentSessionStartFailureRowIdentity } from '#shared/agent-session/failures/structured-agent-session-start-failure-row-key'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { useNativeChatStartFailureNotice } from '../../native-chat/messages/notices/use-native-chat-start-failure-notice'
import { useBotGroupStartFailureNotices } from './use-bot-group-start-failure-notices'

const group = {
  members: [
    { botId: 'fern', sessionId: 'fern-session' },
    { botId: 'moss', sessionId: 'moss-session' }
  ]
}
const bots = [
  { id: 'fern', name: 'Fern' },
  { id: 'moss', name: 'Moss' }
]
const host = { hostLabel: null, remoteHost: false }

const refusals = (...starts: string[]): AgentJournalRenderItem[] =>
  starts.map((start, sequence) => ({
    itemId: agentJournalItemKey(structuredAgentSessionStartFailureRowIdentity(start)),
    revision: 0,
    sequence,
    observedAt: sequence,
    body: {
      kind: 'status',
      tone: 'error',
      ...agentSessionFailureWords(agentSessionFailureFact('conversationOpenElsewhere'), {
        surface: 'row',
        agentName: 'Codex'
      })
    }
  }))

type Member = { items: AgentJournalRenderItem[]; phase: 'ready' | null }

function useRoom({ fern, moss }: { fern: Member; moss: Member }) {
  const notice = (member: Member) => ({
    live: { items: member.items, submissions: [] },
    phase: member.phase,
    agentName: 'Codex',
    host
  })
  const sessions = new Map([
    ['fern-session', { startFailure: useNativeChatStartFailureNotice(notice(fern)) }],
    ['moss-session', { startFailure: useNativeChatStartFailureNotice(notice(moss)) }]
  ])
  return useBotGroupStartFailureNotices([], group, bots, sessions)
}

it('says each refused bot once, until it runs or the reader dismisses it, and again after a new refusal', () => {
  const idle: Member = { items: [], phase: null }
  const fern: Member = { items: refusals('f1', 'f2', 'f3'), phase: null }
  const moss: Member = { items: refusals('m1'), phase: null }
  const room = renderHook(useRoom, { initialProps: { fern, moss: idle } })
  const said = () => room.result.current.map(({ key }) => key)
  expect(said()).toEqual(['start-failure:fern'])

  room.rerender({ fern, moss })
  expect(said()).toEqual(['start-failure:fern', 'start-failure:moss'])

  act(() => room.result.current[0]!.onDismiss!())
  expect(said()).toEqual(['start-failure:moss'])

  room.rerender({ fern: { ...fern, items: refusals('f1', 'f2', 'f3', 'f4') }, moss })
  expect(said()).toEqual(['start-failure:fern', 'start-failure:moss'])

  // Moss runs, and stays recovered once it is idle again.
  room.rerender({ fern, moss: { ...moss, phase: 'ready' } })
  room.rerender({ fern: idle, moss })
  expect(said()).toEqual([])
})
