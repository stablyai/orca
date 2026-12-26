// Unpairing must win over a Home update already on its way to the widget.
import { beforeEach, expect, it, vi } from 'vitest'

type Widget = { bots: { pairedHostId: string }[]; options: { value: string }[]; paired: string[] }
const widget = vi.hoisted((): Widget => ({ bots: [], options: [], paired: [] }))
vi.mock('./bot-widget-layout', () => ({
  botWidget: {
    getTimeline: async () => [],
    updateTimeline: (entries: { props: { bots: { pairedHostId: string }[] } }[]) => {
      widget.bots = entries[0].props.bots
    },
    setConfigurationParameterEnum: (_name: string, options: { value: string }[]) => {
      widget.options = options
    }
  }
}))
vi.mock('../../host-catalog/host-store', () => ({
  loadHostCatalog: async () => widget.paired.map((id) => ({ id }))
}))

import type { BotWidgetSnapshot, BotWidgetSource } from './bot-widget-snapshot'

const source: BotWidgetSource = { bots: { rows: [], computers: [] }, worktreeInfo: {} }
const bot = (host: string): BotWidgetSnapshot['bots'][number] => ({
  key: host,
  botId: host,
  pairedHostId: host,
  computerKey: host,
  name: host,
  pick: host,
  state: 'working',
  offline: false,
  seenAt: 1,
  activityAt: 1
})
vi.mock('./bot-widget-snapshot', async (original) => ({
  ...(await original<typeof import('./bot-widget-snapshot')>()),
  // Home still lists both computers, as it does until it re-reads its own list.
  buildBotWidgetSnapshot: () => ({ bots: [bot('mac'), bot('pc')] })
}))

beforeEach(() => vi.resetModules())

it('takes an unpaired computer off the widget and does not let a stale Home put it back', async () => {
  const { forgetBotWidgetHost, syncBotWidget } = await import('./bot-widget-store.ios')
  widget.paired = ['mac', 'pc']
  syncBotWidget(source, 'en')
  await vi.waitFor(() => expect(widget.bots.map((b) => b.pairedHostId)).toEqual(['mac', 'pc']))

  widget.paired = ['pc']
  syncBotWidget(source, 'de')
  forgetBotWidgetHost('mac')
  syncBotWidget(source, 'fr')
  await vi.waitFor(() => expect(widget.bots.map((b) => b.pairedHostId)).toEqual(['pc']))
  await new Promise((resolve) => setImmediate(resolve))
  expect(widget.bots.map((b) => b.pairedHostId)).toEqual(['pc'])
  expect(widget.options.map((option) => option.value)).toEqual(['Automatic', 'pc'])
})
