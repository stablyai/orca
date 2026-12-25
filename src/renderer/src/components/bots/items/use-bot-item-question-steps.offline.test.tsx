// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import { botItemAskText } from '../../../../../shared/bots/items/bot-item-ask'
import type { BotItem, BotItemEvent } from '../../../../../shared/bots/items/bot-items'
import type { BotItemPendingComment } from '../../../../../shared/bots/items/bot-item-pending-comments'
import { BotItemOfflineContext } from './bot-item-offline-context'
import { useBotItemQuestionSteps } from './use-bot-item-question-steps'

afterEach(cleanup)

const NOW = 1_800_000_000_000
const HOSTS = 'Use these hostnames?'
const GO = 'Go ahead without a separate OK?'
const PLAN = 'Post the plan first?'
const ask = {
  questions: [HOSTS, GO, PLAN].map((prompt) => ({
    prompt,
    options: [{ label: 'Yes' }, { label: 'No' }]
  }))
}

const asking: BotItemEvent = {
  id: 'e2',
  kind: 'commented',
  actor: { kind: 'bot', botId: 'agent', chatId: 'chat' },
  data: { text: botItemAskText(ask), ask },
  at: NOW
}

const item: BotItem = {
  uid: 'item-offline-1',
  number: 1,
  owner: { botId: 'agent', name: null },
  title: 'Ship it',
  description: null,
  doneMeans: null,
  status: 'needs_you',
  chat: { id: 'chat', kind: 'home', title: null },
  madeBy: null,
  question: { eventId: 'e2', text: botItemAskText(ask) },
  closeNote: null,
  wait: null,
  links: [],
  version: 2,
  lastEventId: 'e3',
  othersLastEventId: 'e3',
  snoozedUntil: null,
  lastActivityAt: NOW,
  createdAt: NOW,
  updatedAt: NOW,
  closedAt: null
}

const bot: Bot = {
  id: 'agent',
  name: 'Agent',
  hostId: 'local',
  folder: 'agent',
  folderWorkspaceId: 'fw-agent',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'chat',
  createdAt: NOW,
  updatedAt: NOW
}

const NO_PENDING: readonly BotItemPendingComment[] = []

it('holds the final multi-question answer while offline, never auto-sends on reconnect, and delivers once on explicit Send', () => {
  const posted: string[] = []
  const send = (text: string): void => {
    posted.push(text)
  }
  let offline = true
  const wrapper = ({ children }: { children: React.ReactNode }): React.JSX.Element => (
    <BotItemOfflineContext value={offline}>{children}</BotItemOfflineContext>
  )
  const hook = renderHook(
    () => useBotItemQuestionSteps(bot, item, [asking], send, NO_PENDING, true),
    { wrapper }
  )

  act(() => hook.result.current.steps!.pick(0, 'Yes'))
  act(() => hook.result.current.steps!.pick(1, 'No'))
  act(() => hook.result.current.steps!.pick(2, 'Yes'))

  expect(posted).toEqual([])
  expect(hook.result.current.steps!.sendDisabled).toBe(true)
  expect(hook.result.current.steps!.picks.map((pick) => pick?.words)).toEqual(['Yes', 'No', 'Yes'])

  let offlineSend: ReturnType<NonNullable<typeof hook.result.current.steps>['send']> | undefined
  act(() => {
    offlineSend = hook.result.current.steps!.send({ index: 2, words: 'Changed' })
  })
  expect(offlineSend).toBe('none')
  expect(posted).toEqual([])
  expect(hook.result.current.steps!.picks.map((pick) => pick?.words)).toEqual(['Yes', 'No', 'Yes'])

  offline = false
  hook.rerender()
  expect(posted).toEqual([])
  expect(hook.result.current.steps!.sendDisabled).toBe(false)

  let onlineSend: ReturnType<NonNullable<typeof hook.result.current.steps>['send']> | undefined
  act(() => {
    onlineSend = hook.result.current.steps!.send()
  })
  expect(onlineSend).toBe('sent')
  expect(posted).toEqual([`${HOSTS} → Yes\n${GO} → No\n${PLAN} → Yes`])
})
