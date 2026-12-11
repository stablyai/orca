import { defineFixture } from '../../component-fixtures/component-fixture'
import { makeBot } from '../automations/automations-page-fixtures'
import { BotPausedBanner } from './BotPausedBanner'

function pausedBanner(quotaPausedBelowPercent?: number) {
  const bot = makeBot({ paused: true, quotaPausedBelowPercent })
  return defineFixture({ width: 640, render: () => <BotPausedBanner bot={bot} /> })
}

export const quotaPause = pausedBanner(15)
export const manualPause = pausedBanner()
