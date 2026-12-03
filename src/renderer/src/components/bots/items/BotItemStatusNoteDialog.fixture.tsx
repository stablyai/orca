import { defineFixture } from '../../../component-fixtures/component-fixture'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import { botItemOpenWork } from '../../../../../shared/bots/bot-item-open-work'
import { BotItemOpenWorkCloseDialog } from './BotItemStatusNoteDialog'

const openWorkItem = makeTestBotItem(42, {
  title: 'Ship close guard for bot items',
  status: 'working',
  links: [
    {
      kind: 'pr',
      ref: 'stablyai/orca#54340',
      pr: {
        shown: true,
        ref: 'stablyai/orca#54340',
        number: 54340,
        url: 'https://github.com/stablyai/orca/pull/54340',
        state: 'open',
        checks: 'pending',
        review: null,
        title: 'Guard bot item close while PRs or workers are open',
        checkedAt: 1_000
      }
    },
    {
      kind: 'dispatch',
      ref: 'ctx_worker_1',
      latest: null,
      title: 'Fix CI lint failure',
      state: 'working',
      host: null,
      startedAt: 1_000,
      settledAt: null,
      report: null,
      pr: null
    },
    {
      kind: 'automation',
      ref: 'auto_watch_1',
      name: 'Watching PR #54340',
      active: true
    }
  ]
})

const openWork = botItemOpenWork(openWorkItem.links)

export const closeDone = defineFixture({
  width: 560,
  render: () => (
    <div className="h-[400px] w-[560px] bg-sidebar">
      <BotItemOpenWorkCloseDialog
        closing={{ items: [openWorkItem], to: 'done', openWork }}
        onConfirm={() => {}}
        onClose={() => {}}
      />
    </div>
  )
})

export const closeCancel = defineFixture({
  width: 560,
  render: () => (
    <div className="h-[400px] w-[560px] bg-sidebar">
      <BotItemOpenWorkCloseDialog
        closing={{ items: [openWorkItem], to: 'canceled', openWork }}
        onConfirm={() => {}}
        onClose={() => {}}
      />
    </div>
  )
})
