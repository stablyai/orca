import { expect, it } from 'vitest'
import { BotItemEventSchema } from '../../shared/bots/bot-item-schema'
import { botItemJsonView } from './bot-item-cli-status'

it.each(['waiting', 'working', 'done'])(
  'serializes the original status in CLI history to %s',
  (to) => {
    const events = [{ fromCustom: 'ready' }, {}].map((origin) =>
      BotItemEventSchema.parse({
        id: 'e2',
        kind: 'status',
        actor: { kind: 'bot', botId: 'demo', chatId: 'home' },
        data: { from: 'planned', ...origin, to },
        at: 1000
      })
    )
    const target = to === 'working' ? 'in_progress' : to
    expect(JSON.parse(JSON.stringify(botItemJsonView({ events })))).toMatchObject({
      events: [{ data: { from: 'ready', to: target } }, { data: { from: 'planned', to: target } }]
    })
  }
)
