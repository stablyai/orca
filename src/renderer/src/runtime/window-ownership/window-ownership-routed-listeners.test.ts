// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import type { BotOpenRequest } from '../../../../shared/window-ownership/bot-open-request'

const applied = vi.hoisted((): { path: string; current: () => boolean }[] => [])
vi.mock('./bot-open-routing-listener', async () => {
  const { beginLinkOpenRequest } = await import('@/lib/links/link-open-request')
  return {
    applyBotOpenRequest: async (
      { target }: { target: { path: string } },
      order: number | undefined
    ) => {
      applied.push({ path: target.path, current: beginLinkOpenRequest(order) })
    }
  }
})

import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { installBotOpenRoutingListener } from './window-ownership-routed-listeners'

const openFile = (path: string): BotOpenRequest => ({
  hostId: 'local',
  botId: 'bot',
  homeWorkspaceKey: 'folder:home',
  target: { kind: 'file', path, confined: true }
})

it('applies the open main buffered before live ones, and neither beats a newer open made here', async () => {
  let push: (request: BotOpenRequest) => void = () => {}
  let answerPull: (pending: BotOpenRequest) => void = () => {}
  Object.assign(window, {
    api: {
      ownership: {
        onBotOpen: (listener: typeof push) => {
          push = listener
          return () => {}
        },
        consumePendingBotOpen: () =>
          new Promise<BotOpenRequest>((resolve) => {
            answerPull = resolve
          })
      }
    }
  })
  installBotOpenRoutingListener([])

  // Electron can deliver a push ahead of the answer that was sent before it.
  push(openFile('live.md'))
  answerPull(openFile('buffered.md'))
  await vi.waitFor(() => expect(applied).toHaveLength(2))
  expect(applied.map(({ path, current }) => [path, current()])).toEqual([
    ['buffered.md', false],
    ['live.md', true]
  ])

  applied.length = 0
  installBotOpenRoutingListener([])
  push(openFile('older.md'))
  const newerIsCurrent = beginLinkOpenRequest()
  answerPull(openFile('oldest.md'))
  await vi.waitFor(() => expect(applied).toHaveLength(2))
  expect(applied.map(({ current }) => current())).toEqual([false, false])
  expect(newerIsCurrent()).toBe(true)
})
