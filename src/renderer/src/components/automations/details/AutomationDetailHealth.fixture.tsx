import { defineFixture } from '../../../component-fixtures/component-fixture'
import { EVENT_ONLY_SCHEDULE } from '../../../../../shared/automation-event-triggers'
import type { Automation } from '../../../../../shared/automations/automation-definition'
import { makeAutomation, makeRun, makeRunUsage } from '../automations-page-fixtures'
import { AutomationDetailHealth } from './AutomationDetailHealth'

const NOW = Date.UTC(2026, 10, 27, 6, 10)
const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE

function renderHealth(overrides: Partial<Automation>) {
  return (
    <div className="bg-background p-4 text-foreground">
      <AutomationDetailHealth
        automation={makeAutomation(overrides)}
        runs={[]}
        latestRun={undefined}
        now={NOW}
      />
    </div>
  )
}

export const overdue = defineFixture({
  width: 720,
  render: () => renderHealth({ nextRunAt: NOW - 20 * HOUR })
})

export const startingNow = defineFixture({
  width: 720,
  render: () => renderHealth({ nextRunAt: NOW - 2 * MINUTE })
})

export const upcoming = defineFixture({
  width: 720,
  render: () => renderHealth({ nextRunAt: NOW + 3 * HOUR })
})

export const paused = defineFixture({
  width: 720,
  render: () => renderHealth({ enabled: false, nextRunAt: NOW - 20 * HOUR })
})

export const eventsOnly = defineFixture({
  width: 720,
  render: () => renderHealth({ ...EVENT_ONLY_SCHEDULE, nextRunAt: 0 })
})

export const promptCache = defineFixture({
  width: 900,
  render: () => (
    <div className="bg-background p-4 text-foreground">
      <AutomationDetailHealth
        automation={makeAutomation({ nextRunAt: NOW + 3 * HOUR })}
        runs={[
          makeRun({
            id: 'run-2',
            startedAt: 20,
            usage: makeRunUsage({
              providerSessionId: 'session-1',
              inputTokens: 4_000,
              cacheReadTokens: 112_000,
              cacheWriteTokens: 4_000
            })
          }),
          makeRun({
            id: 'run-1',
            startedAt: 10,
            usage: makeRunUsage({
              providerSessionId: 'session-1',
              inputTokens: 9_000,
              cacheReadTokens: 61_000,
              cacheWriteTokens: 30_000
            })
          }),
          makeRun({
            id: 'run-0',
            startedAt: 5,
            usage: makeRunUsage({
              providerSessionId: 'session-0',
              inputTokens: 2_000,
              cacheReadTokens: 12_000,
              cacheWriteTokens: 6_000
            })
          })
        ]}
        latestRun={undefined}
        now={NOW}
      />
    </div>
  )
})
