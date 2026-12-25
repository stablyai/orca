import { useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { makeTestBotItem } from '../../../../../shared/bots/items/bot-item.test-fixture'
import { BotItemPane } from './BotItemPane'
import type { BotItemWalkState } from './use-bot-item-walk'

const walk: BotItemWalkState = {
  uid: 'pending-item',
  place: null,
  pending: false,
  failed: false,
  canStep: () => false,
  open: () => {},
  step: () => {},
  retry: () => {},
  markGone: () => {},
  close: () => null
}

function pendingRead(): void {
  const runtime = window.api.runtime
  Reflect.set(window.api, 'runtime', {
    ...runtime,
    call: (request: Parameters<typeof runtime.call>[0]) =>
      request.method === 'bots.items.owner.show' ? new Promise(() => {}) : runtime.call(request)
  })
}

function pendingActivityRead(): void {
  stubBots([fixtureCos])
  pendingRead()
}

const listedItem = makeTestBotItem(6, { title: 'Ship the share dialog' })

function PendingPane({
  height = 600,
  stepping = false,
  listed = false
}: {
  height?: number
  stepping?: boolean
  /** Opened from its list row: only its Activity is still being read. */
  listed?: boolean
}): React.JSX.Element {
  const [home, setHome] = useState(false)
  const [index, setIndex] = useState(0)
  const uid = stepping ? `pending-item-${index}` : 'pending-item'
  const state: BotItemWalkState = stepping
    ? {
        ...walk,
        uid,
        place: { index: index + 1, total: 3 },
        canStep: (direction) => index + direction >= 0 && index + direction < 3,
        step: (direction) => setIndex(index + direction)
      }
    : walk
  return (
    <div className="flex flex-col bg-sidebar" style={{ height }}>
      {home ? (
        <div data-bot-home-panel="">Home</div>
      ) : (
        <BotItemPane
          bot={fixtureCos}
          uid={listed ? listedItem.uid : uid}
          listed={listed ? listedItem : undefined}
          walk={state}
          offline={false}
          onBack={() => setHome(true)}
        />
      )}
    </div>
  )
}

export const pending = defineFixture({
  width: 392,
  setup: pendingRead,
  render: () => <PendingPane />
})

export const narrow = defineFixture({
  width: 312,
  setup: pendingRead,
  render: () => <PendingPane />
})

export const shortNarrow = defineFixture({
  width: 252,
  setup: pendingRead,
  render: () => <PendingPane height={360} />
})

export const clipped = defineFixture({
  width: 252,
  setup: pendingRead,
  render: () => <PendingPane height={160} />
})

export const stepping = defineFixture({
  width: 312,
  setup: pendingRead,
  render: () => <PendingPane stepping />
})

export const activity = defineFixture({
  width: 392,
  setup: pendingActivityRead,
  render: () => <PendingPane listed />
})

export const activityWide = defineFixture({
  width: 600,
  setup: pendingActivityRead,
  render: () => <PendingPane listed />
})

// Too short for the bars: they are cut at the comment box and the page does not scroll.
export const activityShort = defineFixture({
  width: 312,
  setup: pendingActivityRead,
  render: () => <PendingPane listed height={440} />
})
