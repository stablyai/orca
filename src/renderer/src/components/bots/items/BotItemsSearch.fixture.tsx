import { defineFixture } from '../../../component-fixtures/component-fixture'
import {
  BotPanelFrame,
  botPanelPage,
  fixtureCos,
  stubBotPanel
} from '../../../component-fixtures/fixture-bot-panel'
import { RIGHT_SIDEBAR_MIN_WIDTH } from '../../right-sidebar/layout/right-sidebar-width'
import type { BotActivity } from '../../../../../shared/bots/bot-activity-model'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'

// A bot's Home with its item search: the grouped list with the search toggle, then a query's results,
// open and closed items together, each with the comment words that matched.
const now = Date.now()
const hour = 3_600_000
const day = 24 * hour

const activity: BotActivity = {
  workers: [],
  inProgress: [],
  completed: [],
  automations: [],
  waits: [],
  upNext: { state: { running: false, seenAt: 0 }, items: [] }
}

const headline = makeTestBotItem(212, {
  title: 'Pick the release headline',
  status: 'needs_you',
  lastActivityAt: now - 2 * hour
})
const reconnect = makeTestBotItem(209, {
  title: 'Fix the flaky reconnect test',
  lastActivityAt: now - 5 * hour
})
const docs = makeTestBotItem(205, {
  title: 'Plan the docs cleanup',
  status: 'planned',
  lastActivityAt: now - day
})
const notes = makeTestBotItem(164, {
  title: 'Draft the 2.1 changelog',
  status: 'done',
  lastActivityAt: now - 9 * day
})
const template = makeTestBotItem(131, {
  title: 'Release notes template',
  status: 'done',
  lastActivityAt: now - 30 * day
})
const translations = makeTestBotItem(118, {
  title: 'Ask for translations',
  status: 'canceled',
  lastActivityAt: now - 41 * day
})

const ITEMS: BotItem[] = [headline, reconnect, docs, notes, template, translations]

type Hit = { item: BotItem; snippet: string | null }

const HITS: Hit[] = [
  { item: template, snippet: null },
  {
    item: notes,
    snippet:
      'Posted the 【release notes】 draft in the docs channel, with the two breaking changes listed first…'
  },
  {
    item: headline,
    snippet:
      '…the headline sits on top of the 【release notes】, so it needs picking before Friday.'
  },
  {
    item: translations,
    snippet: '…dropped: the 【release notes】 ship in English only this time.'
  }
]

function stubSearch(): () => void {
  const panel = stubBotPanel(activity, { ...fixtureCos, name: 'Release Helper' }, [], ITEMS)
  return () => {
    panel()
    const runtime = window.api.runtime
    const fallback = runtime.call
    Reflect.set(window.api, 'runtime', {
      ...runtime,
      call: async (request: Parameters<typeof fallback>[0]) => {
        if (request.method !== 'bots.items.search') {
          return fallback(request)
        }
        const params = request.params
        const asked = typeof params === 'object' && params !== null && 'query' in params
        const hits = asked && params.query === 'release notes' ? HITS : []
        return {
          ok: true,
          result: {
            items: hits.map((hit) => hit.item),
            matches: hits.map((hit) => ({
              item: hit.item.number,
              events: hit.snippet ? [{ snippet: hit.snippet }] : []
            }))
          }
        }
      }
    })
  }
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 600))

function scene(width: number, query: string | null) {
  return defineFixture({
    width,
    store: botPanelPage(true, null),
    setup: stubSearch(),
    interact: async (frame) => {
      await settle()
      if (query === null) {
        return
      }
      frame.querySelector<HTMLButtonElement>('[aria-label="Search items"]')?.click()
      await settle()
      const input = frame.querySelector<HTMLInputElement>('[data-bot-items-search-field] input')
      if (input) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
        setter?.call(input, query)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }
      await settle()
    },
    render: () => (
      <div className="flex h-[560px] flex-col *:min-h-0 *:flex-1">
        <BotPanelFrame />
      </div>
    )
  })
}

export const before = scene(380, null)
export const results = scene(380, 'release notes')
export const narrowResults = scene(RIGHT_SIDEBAR_MIN_WIDTH, 'release notes')
export const noMatch = scene(380, 'quarterly budget')
