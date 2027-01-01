import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { Dialog } from '@/components/ui/dialog'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { BotBatchDeleteText } from './BotBatchDeleteText'

const questionFor = (...names: string[]) => {
  const asked = names.map((name) => ({
    bot: makeTestBot({ id: name, name }),
    plan: { shared: false, folder: 'trash' as const, agentsKeepingCopies: [], chats: [] }
  }))
  const text = createElement(BotBatchDeleteText, { asked, soFar: null })
  return renderToStaticMarkup(createElement(Dialog, { open: true }, text)).replaceAll(
    /<[^>]*>/g,
    '|'
  )
}

// Deleted chats can't be brought back, so a wrong bot in the selection has to be seen before.
it('names the first five bots it deletes for good, and counts the rest', () => {
  expect(questionFor('Scout', 'Fern')).toContain('|Scout, Fern|')
  expect(questionFor('Scout', 'Fern', 'Basil', 'Moss', 'Olive')).toContain(
    '|Scout, Fern, Basil, Moss, Olive|'
  )
  expect(questionFor('Scout', 'Fern', 'Basil', 'Moss', 'Olive', 'Juniper', 'Alder')).toContain(
    '|Scout, Fern, Basil, Moss, Olive and 2 more|'
  )
})
