// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import type { BotGroup, BotGroupMessage } from '#shared/bots/groups/bot-group'
import { useBotGroupReaders } from './use-bot-group-readers'

const group = {
  hostId: 'local',
  members: [{ botId: 'bot-1', sessionId: 'member-1' }]
} satisfies Pick<BotGroup, 'hostId' | 'members'>
const messages: BotGroupMessage[] = []
const noBots: Bot[] = []

const bot = (folderWorkspaceId: string, agent: Bot['agent']): Bot =>
  makeTestBot({ id: 'bot-1', folderWorkspaceId, agent })

afterEach(cleanup)

it('refreshes a reader’s bot workspace and agent when the resolved bot changes', () => {
  const view = renderHook(
    ({ bots }: { bots: Bot[] }) => useBotGroupReaders(group, bots, messages),
    {
      initialProps: { bots: noBots }
    }
  )
  expect(view.result.current).toEqual([])

  view.rerender({ bots: [bot('home-a', 'codex')] })
  expect(view.result.current).toMatchObject([
    {
      sessionId: 'member-1',
      agent: 'codex',
      botWorkspaceId: 'folder:home-a'
    }
  ])

  view.rerender({ bots: [bot('home-b', 'claude')] })
  expect(view.result.current).toMatchObject([
    {
      sessionId: 'member-1',
      agent: 'claude',
      botWorkspaceId: 'folder:home-b'
    }
  ])
})
