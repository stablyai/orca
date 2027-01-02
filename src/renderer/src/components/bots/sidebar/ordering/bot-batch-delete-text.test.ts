import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { Dialog } from '@/components/ui/dialog'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import type { BotToDelete } from '@/components/bots/core/use-delete-bot'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { BotBatchDeleteText, type BotDeleteOutcomes } from './BotBatchDeleteText'

const PLAN = { shared: false, folder: 'trash' as const, agentsKeepingCopies: [], chats: [] }
const toDelete = (name: string, hostId: ExecutionHostId = 'local'): BotToDelete => ({
  bot: stampBotHost(hostId, makeTestBot({ id: name, name })),
  plan: PLAN
})
const questionFor = (asked: BotToDelete[], soFar: BotDeleteOutcomes | null = null) => {
  const text = createElement(BotBatchDeleteText, { asked, soFar })
  return renderToStaticMarkup(createElement(Dialog, { open: true }, text)).replaceAll(
    /<[^>]*>/g,
    '|'
  )
}

// Deleted chats can't be brought back, so a wrong bot in the selection has to be seen before.
it('names the bots it is about to delete for good, also when it asks again', () => {
  const [scout, fern, basil] = ['Scout', 'Fern', 'Basil'].map((name) => toDelete(name))
  const more = ['Moss', 'Olive', 'Juniper', 'Alder'].map((name) => toDelete(name))
  expect(questionFor([scout, fern, basil, ...more])).toContain(
    '|Scout, Fern, Basil, Moss, Olive and 2 more|'
  )

  const soFar: BotDeleteOutcomes = new Map([scout, fern, basil].map(({ bot }) => [bot, 'kept']))
  expect(questionFor([fern, basil], soFar)).toContain(
    '|Not deleted: Scout, Fern, Basil.||Fern, Basil|'
  )

  const [moss, olive] = ['Moss', 'Olive'].map((name) => toDelete(name, 'runtime:studio'))
  expect(questionFor([moss, scout, olive])).toMatch(/\|studio\|+Moss, Olive\|[^,]*\|Scout\|/)
})
