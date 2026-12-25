import { defineFixture } from '../../../component-fixtures/component-fixture'
import { refreshBotDingTalk } from '@/lib/bot-dingtalk-state'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { LazyAddConnectorDialog } from '../create/lazy-bot-dialogs'
import { empty, settle, stub } from '../connectors/bot-connectors-host-fixture'
import { BotWhoCanAskPage } from '../settings-view/BotWhoCanAskPage'

const clientId = 'fixture-client'
const bot = {
  ...empty,
  dingtalkApp: { clientId },
  members: [{ source: 'dingtalk', workspaceId: clientId, id: 'fixture-one', name: 'Chen Yu' }]
}
const app = {
  botId: bot.id,
  clientId,
  connection: 'connected',
  ownerStaffId: 'fixture-owner',
  ownerName: 'Lin Chen'
}
const recent = [
  { staffId: 'fixture-two', name: '林夏' },
  { staffId: 'fixture-three', name: 'Alex Li' }
]

function setup(connected: boolean, people = recent) {
  stub({ bots: [connected ? bot : empty], linearLinked: false, composio: false })
  const runtime = window.api.runtime
  Reflect.set(window.api, 'runtime', {
    ...runtime,
    call: async (request: Parameters<typeof runtime.call>[0]) => {
      if (request.method === 'bots.dingtalk.state') {
        return { ok: true, result: { ok: true, value: connected ? [app] : [] } }
      }
      if (request.method === 'bots.dingtalk.people') {
        const params = request.params
        const query =
          params && typeof params === 'object' && 'query' in params
            ? String(params.query).toLowerCase()
            : ''
        const matches = people.filter((p) => p.name.toLowerCase().includes(query))
        return { ok: true, result: { ok: true, value: { people: matches } } }
      }
      return runtime.call(request)
    }
  })
  void refreshBotDingTalk(bot.hostId)
}

export const catalog = defineFixture({
  width: 1000,
  setup: () => setup(false),
  render: () => (
    <ConfirmationDialogProvider>
      <LazyAddConnectorDialog bot={empty} open onOpenChange={() => {}} onAdd={() => {}} />
    </ConfirmationDialogProvider>
  ),
  interact: async () => {
    await refreshBotDingTalk(empty.hostId)
  }
})

function settings(picker: boolean, people = recent) {
  return defineFixture({
    width: 520,
    setup: () => setup(true, people),
    render: () => (
      <ConfirmationDialogProvider>
        <div className="bg-background p-4">
          <BotWhoCanAskPage bot={bot} />
        </div>
      </ConfirmationDialogProvider>
    ),
    interact: async (frame) => {
      await refreshBotDingTalk(bot.hostId)
      await settle(100)
      if (picker) {
        frame.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')?.click()
        await settle(500)
      }
    }
  })
}

export const whoCanAsk = settings(false)
export const pickPeople = settings(true)
export const emptyPeople = settings(true, [])
