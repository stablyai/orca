import { defineFixture } from '../../../component-fixtures/component-fixture'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { HOME_ROTATION_OFF } from '#shared/bots/bot-home-rotation'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { BotHomeRotationSection } from './BotHomeRotationSection'

function form(width: number, on: boolean, page = false) {
  const bot = makeTestBot({
    homeRotation: {
      setting: {
        ...HOME_ROTATION_OFF,
        on,
        dailyAt: '03:00',
        afterTurns: 100,
        contextTokens: 200000,
        saveOpenItems: true,
        resumeInProgress: on
      },
      since: 1
    }
  })
  return defineFixture({
    width,
    setup: () => stubBots([bot]),
    render: () => (
      <div className={page ? 'settings-view-shell bg-background px-8 py-6' : 'bg-sidebar p-3'}>
        <div className={page ? 'mx-auto max-w-[680px]' : undefined}>
          <BotHomeRotationSection bot={bot} />
        </div>
      </div>
    )
  })
}

export const enabled = form(380, true)
export const narrow = form(280, true)
export const page = form(900, true, true)
export const disabled = form(380, false)
