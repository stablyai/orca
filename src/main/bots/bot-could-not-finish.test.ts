// Each failed run keeps its own owner notice, so a later failure never replaces an unread one.
import { describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../shared/automations/automation-definition'
import type { OwnerNotice } from '../runtime/push/notifications/runtime-mobile-notification-controller'
import { BOT_FOLDER_MISSING } from '../automations/bot-run-target'
import { makeTestBot } from './bot.test-fixture'
import { botRunNotLaunchedAlerts, botRunRefusalAlerts } from './bot-could-not-finish'

const bot = makeTestBot()
const automation: Pick<Automation, 'name' | 'bot'> = {
  name: 'Daily digest',
  bot: { botId: bot.id, runsIn: 'chat', resultsTo: 'chat' }
}

function noticeIds(): { notify: (notice: OwnerNotice) => void; ids: () => string[] } {
  const notify = vi.fn<(notice: OwnerNotice) => void>()
  return { notify, ids: () => notify.mock.calls.map(([notice]) => notice.id) }
}

describe('bot could-not-finish notice ids', () => {
  it('gives two runs of one automation that never launched their own notices', () => {
    const deps = noticeIds()
    const alert = botRunNotLaunchedAlerts(deps, () => [bot])

    alert(automation, 'run-1')
    alert(automation, 'run-2')

    const [first, second] = deps.ids()
    expect(first).toContain('run-1')
    expect(second).toContain('run-2')
    expect(first).not.toBe(second)
  })

  it('names the run in a refused run whose folder is gone', () => {
    const deps = noticeIds()
    botRunRefusalAlerts(deps, () => [bot])(automation, BOT_FOLDER_MISSING, 'run-7')

    expect(deps.ids()).toEqual([expect.stringContaining('run-7')])
  })

  it('keeps one notice per automation for runs a restart stranded without a run id', () => {
    const deps = noticeIds()
    const alert = botRunNotLaunchedAlerts(deps, () => [bot])

    alert(automation)
    alert(automation)

    const [first, second] = deps.ids()
    expect(first).toBe(second)
  })
})
